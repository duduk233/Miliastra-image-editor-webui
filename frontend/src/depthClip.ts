/**
 * Near-plane clipping for the orthographic UI plane.
 *
 * Device evidence (TILE-DIE 01, PC 1600x900): an 18x240 face tilted +51 deg
 * around X is cut about 51 canvas units below its centre. The opposite end
 * stays complete. The cut swaps sides at -51. We estimate the near depth
 * as 51 * tan(51°) ≈ 63. Both the parent scaleZ=0.1 and the flat alternative
 * (no X tilt, parent scaleY=cos(51°)) preserve the full ruler.
 *
 * Local faces use the editor's Y-down box coordinates. Internally the depth
 * row is the same Z-X-Y (Ry * Rx * Rz) basis as rotation.ts/rotation.py with
 * Y-up local coordinates, where the visible half-space is z >= -63. A local
 * Y-down point therefore gets depth m[8]*x - m[9]*y + m[11].
 */

export const NEAR_CLIP_DEPTH = 63;

const DEG = Math.PI / 180;
const EPSILON = 1e-9;

/** Row-major 3x4 affine matrix, matching the simulator's spatial matrices. */
export type SpatialMatrix = readonly [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number
];

export type RotationLike = { rotation: number; rotationX?: number; rotationY?: number };

export type FaceTransform = {
  /** Local axes scale before rotation. */
  scaleX?: number;
  scaleY?: number;
  scaleZ?: number;
  /** Face centre offset from the rotation pivot, in Y-up local units. */
  originX?: number;
  originY?: number;
  /** Pivot translation in the parent coordinate space. */
  x?: number;
  y?: number;
  z?: number;
};

export type DepthElement = RotationLike & {
  width: number;
  height: number;
  type?: string;
  textBox?: { scaleX?: number; scaleY?: number };
};

export type FaceClip =
  | { status: "full"; polygon: null }
  | { status: "empty"; polygon: null }
  | { status: "partial"; polygon: ReadonlyArray<readonly [number, number]> };

const full = (): FaceClip => ({ status: "full", polygon: null });
const empty = (): FaceClip => ({ status: "empty", polygon: null });

function finiteOr(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) ? (value as number) : fallback;
}

function clean(value: number): number {
  return Math.abs(value) < 1e-12 ? 0 : value;
}

/** Local face matrix in Y-up coordinates. Scale is applied in local axes. */
export function localFaceMatrix(
  rotation: RotationLike,
  transform: FaceTransform = {}
): SpatialMatrix {
  const rx = (rotation.rotationX ?? 0) * DEG;
  const ry = (rotation.rotationY ?? 0) * DEG;
  const rz = (rotation.rotation ?? 0) * DEG;
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  const scaleX = finiteOr(transform.scaleX, 1);
  const scaleY = finiteOr(transform.scaleY, 1);
  const scaleZ = finiteOr(transform.scaleZ, 1);
  const a = clean((cy * cz + sy * sx * sz) * scaleX);
  const b = clean(cx * sz * scaleX);
  const c = clean((-cy * sz + sy * sx * cz) * scaleY);
  const d = clean(cx * cz * scaleY);
  const zx = clean((-sy * cz + cy * sx * sz) * scaleX);
  const zy = clean((sy * sz + cy * sx * cz) * scaleY);
  const originX = finiteOr(transform.originX, 0);
  const originY = finiteOr(transform.originY, 0);
  const tx = finiteOr(transform.x, 0) + a * originX + c * originY;
  const ty = finiteOr(transform.y, 0) + b * originX + d * originY;
  const tz = finiteOr(transform.z, 0) + zx * originX + zy * originY;
  return [
    a, c, clean(sy * cx * scaleZ), tx,
    b, d, clean(-sx * scaleZ), ty,
    zx, zy, clean(cy * cx * scaleZ), tz
  ];
}

/** outer * inner, i.e. apply inner first then outer. */
export function composeSpatial(outer: SpatialMatrix, inner: SpatialMatrix): SpatialMatrix {
  const result = new Array<number>(12).fill(0);
  for (let row = 0; row < 12; row += 4) {
    for (let column = 0; column < 4; column += 1) {
      result[row + column] = clean(
        outer[row] * inner[column] +
        outer[row + 1] * inner[4 + column] +
        outer[row + 2] * inner[8 + column]
      );
    }
    result[row + 3] += outer[row + 3];
  }
  return result as unknown as SpatialMatrix;
}

/** Matrix for a scene element. Groups have no separate 3D transform here. */
export function elementSpatialMatrix(element: DepthElement): SpatialMatrix {
  const text = element.type === "textbox" ? element.textBox : undefined;
  return localFaceMatrix(element, {
    scaleX: finiteOr(text?.scaleX, 1),
    scaleY: finiteOr(text?.scaleY, 1)
  });
}

function depthAt(x: number, y: number, matrix: SpatialMatrix): number {
  // Local Y-down is negated for the Y-up spatial basis.
  return matrix[8] * x - matrix[9] * y + matrix[11];
}

function clipAgainstNearPlane(
  polygon: ReadonlyArray<readonly [number, number]>,
  matrix: SpatialMatrix,
  near: number
): Array<[number, number]> {
  const limit = -near;
  const result: Array<[number, number]> = [];
  for (let index = 0; index < polygon.length; index += 1) {
    const current = polygon[index];
    const previous = polygon[(index + polygon.length - 1) % polygon.length];
    const currentDepth = depthAt(current[0], current[1], matrix);
    const previousDepth = depthAt(previous[0], previous[1], matrix);
    const currentInside = currentDepth >= limit - EPSILON;
    const previousInside = previousDepth >= limit - EPSILON;
    if (currentInside !== previousInside) {
      const t = (limit - previousDepth) / (currentDepth - previousDepth);
      result.push([
        clean(previous[0] + (current[0] - previous[0]) * t),
        clean(previous[1] + (current[1] - previous[1]) * t)
      ]);
    }
    if (currentInside) result.push([clean(current[0]), clean(current[1])]);
  }
  return result.filter((point, index, points) => {
    if (index === 0) return true;
    const prior = points[index - 1];
    return Math.abs(point[0] - prior[0]) > EPSILON || Math.abs(point[1] - prior[1]) > EPSILON;
  });
}

/**
 * Intersect a rectangular face with the camera-side half-space.
 * The polygon stays in the element's Y-down, centre-relative coordinates.
 */
export function faceNearClip(
  width: number,
  height: number,
  matrix: SpatialMatrix,
  near = NEAR_CLIP_DEPTH
): FaceClip {
  if (!(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0)) return empty();
  if (!(Number.isFinite(near) && near >= 0)) return full();
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  const corners: Array<[number, number]> = [
    [-halfWidth, -halfHeight],
    [halfWidth, -halfHeight],
    [halfWidth, halfHeight],
    [-halfWidth, halfHeight]
  ];
  const limit = -near;
  const depths = corners.map(([x, y]) => depthAt(x, y, matrix));
  if (depths.every((depth) => depth >= limit - EPSILON)) return full();
  if (depths.every((depth) => depth < limit - EPSILON)) return empty();
  const polygon = clipAgainstNearPlane(corners, matrix, near);
  return polygon.length >= 3 ? { status: "partial", polygon } : empty();
}

/** Near clip a scene element using its own (possibly text-scaled) face plane. */
export function elementNearClip(element: DepthElement): FaceClip {
  if (!(Number.isFinite(element.rotationX ?? 0) && Number.isFinite(element.rotationY ?? 0))) {
    return full();
  }
  if (Math.abs(element.rotationX ?? 0) < EPSILON && Math.abs(element.rotationY ?? 0) < EPSILON) {
    return full();
  }
  return faceNearClip(element.width, element.height, elementSpatialMatrix(element));
}

function formatPercent(value: number): string {
  const rounded = Math.abs(value) < 1e-7 ? 0 : value;
  return `${Number(rounded.toFixed(4))}%`;
}

/**
 * TextBoxPreview scales around its centre inside the unscaled shape-content
 * wrapper. Convert the local cut to that wrapper's coordinates.
 */
export function elementNearClipCss(element: DepthElement): string | undefined {
  const clip = elementNearClip(element);
  if (clip.status === "full") return undefined;
  if (clip.status === "empty") return "polygon(0 0, 0 0, 0 0)";
  const text = element.type === "textbox" ? element.textBox : undefined;
  const sx = finiteOr(text?.scaleX, 1), sy = finiteOr(text?.scaleY, 1);
  const points = clip.polygon.map(([x, y]) =>
    `${formatPercent((sx * x / element.width + 0.5) * 100)} ${formatPercent((sy * y / element.height + 0.5) * 100)}`
  );
  return `polygon(${points.join(", ")})`;
}
