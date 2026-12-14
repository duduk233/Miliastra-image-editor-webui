"""Near-plane clipping for tilted UI faces.

TILE-DIE 01 (PC 1600x900) shows an 18x240 face tilted 51 degrees around X
cut about 51 canvas units below the centre. The cut swaps sides at -51.
We estimate the near depth as 51 * tan(51°) ≈ 63. Both the parent scaleZ=0.1
and the flat alternative (no X tilt, parent scaleY=cos(51°)) keep the full face.

The scene model stores the editor's Y-down local coordinates. Internally this
module uses the same Y-up Z-X-Y basis as ``rotation.py`` (``Ry * Rx * Rz``),
where the visible side is ``z >= -63``. For a Y-down local point ``(x, y)`` the
depth is ``m[8] * x - m[9] * y + m[11]``.

Known boundary: groups in this editor have no independent 3D transform, so the
exported scene stores already-flattened element axes. ``compose_spatial`` and
``local_face_matrix`` still implement nesting, eccentric pivots and Z scale for
renderers/tests that do carry a parent matrix.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Literal, Sequence

from PIL import Image, ImageChops, ImageDraw

NEAR_CLIP_DEPTH = 63.0
_EPSILON = 1e-9
_SUPERSAMPLE = 4

# Row-major 3x4 affine matrix, matching the simulator's spatial matrices.
SpatialMatrix = tuple[float, ...]
Point = tuple[float, float]


@dataclass(frozen=True)
class FaceClip:
    status: Literal["full", "empty", "partial"]
    polygon: tuple[Point, ...] = ()

    @classmethod
    def full(cls) -> "FaceClip":
        return cls("full")

    @classmethod
    def empty(cls) -> "FaceClip":
        return cls("empty")


def _clean(value: float) -> float:
    return 0.0 if abs(value) < 1e-12 else value


def _number(value, fallback: float) -> float:
    try:
        result = float(value)
    except (TypeError, ValueError):
        return fallback
    return result if math.isfinite(result) else fallback


def local_face_matrix(
    rotation: float = 0.0,
    rotation_x: float = 0.0,
    rotation_y: float = 0.0,
    *,
    scale: Sequence[float] = (1.0, 1.0, 1.0),
    origin: Sequence[float] = (0.0, 0.0),
    translation: Sequence[float] = (0.0, 0.0, 0.0),
) -> SpatialMatrix:
    """Local face matrix in Y-up coordinates, with scale in local axes.

    ``origin`` is the face centre offset from the rotation pivot. The result is
    useful for composing a parent transform before evaluating the near plane.
    """
    rx, ry, rz = map(math.radians, (rotation_x, rotation_y, rotation))
    cx, sx = math.cos(rx), math.sin(rx)
    cy, sy = math.cos(ry), math.sin(ry)
    cz, sz = math.cos(rz), math.sin(rz)
    scale_x = _number(scale[0], 1.0)
    scale_y = _number(scale[1], 1.0)
    scale_z = _number(scale[2], 1.0)
    a = _clean((cy * cz + sy * sx * sz) * scale_x)
    b = _clean(cx * sz * scale_x)
    c = _clean((-cy * sz + sy * sx * cz) * scale_y)
    d = _clean(cx * cz * scale_y)
    zx = _clean((-sy * cz + cy * sx * sz) * scale_x)
    zy = _clean((sy * sz + cy * sx * cz) * scale_y)
    origin_x = _number(origin[0], 0.0)
    origin_y = _number(origin[1], 0.0)
    tx = _number(translation[0], 0.0) + a * origin_x + c * origin_y
    ty = _number(translation[1], 0.0) + b * origin_x + d * origin_y
    tz = _number(translation[2], 0.0) + zx * origin_x + zy * origin_y
    return (
        a, c, _clean(sy * cx * scale_z), tx,
        b, d, _clean(-sx * scale_z), ty,
        zx, zy, _clean(cy * cx * scale_z), tz,
    )


def compose_spatial(parent: SpatialMatrix, inner: SpatialMatrix) -> SpatialMatrix:
    """Return ``parent * inner`` (apply ``inner`` first, then ``parent``)."""
    output = [0.0] * 12
    for row in range(0, 12, 4):
        for column in range(4):
            output[row + column] = _clean(
                parent[row] * inner[column]
                + parent[row + 1] * inner[4 + column]
                + parent[row + 2] * inner[8 + column]
            )
        output[row + 3] += parent[row + 3]
    return tuple(output)


def element_face_matrix(element) -> SpatialMatrix:
    """Face matrix for a scene element; groups carry no separate 3D transform."""
    box = getattr(element, "textBox", None) if getattr(element, "type", None) == "textbox" else None
    scale_x = _number(getattr(box, "scaleX", 1.0) if box is not None else 1.0, 1.0)
    scale_y = _number(getattr(box, "scaleY", 1.0) if box is not None else 1.0, 1.0)
    return local_face_matrix(
        _number(getattr(element, "rotation", 0.0), 0.0),
        _number(getattr(element, "rotationX", 0.0), 0.0),
        _number(getattr(element, "rotationY", 0.0), 0.0),
        scale=(scale_x, scale_y, 1.0),
    )


def _depth_at(x: float, y: float, matrix: SpatialMatrix) -> float:
    return matrix[8] * x - matrix[9] * y + matrix[11]


def _clip_polygon(polygon: Sequence[Point], matrix: SpatialMatrix, near: float) -> list[Point]:
    limit = -near
    result: list[Point] = []
    for index, current in enumerate(polygon):
        previous = polygon[(index + len(polygon) - 1) % len(polygon)]
        current_depth = _depth_at(*current, matrix)
        previous_depth = _depth_at(*previous, matrix)
        current_inside = current_depth >= limit - _EPSILON
        previous_inside = previous_depth >= limit - _EPSILON
        if current_inside != previous_inside:
            t = (limit - previous_depth) / (current_depth - previous_depth)
            result.append((_clean(previous[0] + (current[0] - previous[0]) * t),
                           _clean(previous[1] + (current[1] - previous[1]) * t)))
        if current_inside:
            result.append((_clean(current[0]), _clean(current[1])))
    return [point for index, point in enumerate(result)
            if index == 0 or abs(point[0] - result[index - 1][0]) > _EPSILON
            or abs(point[1] - result[index - 1][1]) > _EPSILON]


def face_near_clip(
    width: float,
    height: float,
    matrix: SpatialMatrix,
    near: float = NEAR_CLIP_DEPTH,
) -> FaceClip:
    """Intersect a rectangular face with the camera-side half-space."""
    if not (math.isfinite(width) and width > 0 and math.isfinite(height) and height > 0):
        return FaceClip.empty()
    if not (math.isfinite(near) and near >= 0):
        return FaceClip.full()
    half_width, half_height = width / 2, height / 2
    corners = [
        (-half_width, -half_height),
        (half_width, -half_height),
        (half_width, half_height),
        (-half_width, half_height),
    ]
    limit = -near
    depths = [_depth_at(x, y, matrix) for x, y in corners]
    if all(depth >= limit - _EPSILON for depth in depths):
        return FaceClip.full()
    if all(depth < limit - _EPSILON for depth in depths):
        return FaceClip.empty()
    polygon = _clip_polygon(corners, matrix, near)
    if len(polygon) < 3:
        return FaceClip.empty()
    return FaceClip("partial", tuple(polygon))


def element_near_clip(element, *, width: float | None = None, height: float | None = None,
                      near: float = NEAR_CLIP_DEPTH) -> FaceClip:
    """Near clip an element on its own face plane."""
    rotation_x = _number(getattr(element, "rotationX", 0.0), 0.0)
    rotation_y = _number(getattr(element, "rotationY", 0.0), 0.0)
    if abs(rotation_x) < _EPSILON and abs(rotation_y) < _EPSILON:
        return FaceClip.full()
    face_width = _number(width if width is not None else getattr(element, "width", 0.0), 0.0)
    face_height = _number(height if height is not None else getattr(element, "height", 0.0), 0.0)
    return face_near_clip(face_width, face_height, element_face_matrix(element), near)


def mask_projected_face(layer: Image.Image, clip: FaceClip, matrix: Sequence[float], centre: Point) -> None:
    """Clip a private, already projected layer so resampling can't blur the cut."""
    a, b, c, d = matrix
    cx, cy = centre
    width, height = layer.size
    factor = _SUPERSAMPLE if max(width, height) <= 2048 else 2 if max(width, height) <= 4096 else 1
    mask = Image.new("L", (width * factor, height * factor), 0)
    points = [((cx + a * x + c * y) * factor, (cy + b * x + d * y) * factor) for x, y in clip.polygon]
    ImageDraw.Draw(mask).polygon(points, fill=255)
    if factor > 1:
        mask = mask.resize((width, height), Image.Resampling.BOX)
    layer.putalpha(ImageChops.multiply(layer.getchannel("A"), mask))
