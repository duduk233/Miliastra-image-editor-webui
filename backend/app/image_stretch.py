"""Nine-slice texture sampling, including sprites whose center UV span is zero."""
import math

from PIL import Image


def restore_sprite(sprite: Image.Image, meta: dict | None) -> Image.Image:
    """The standalone PNG is already cropped. Only restore the bottom-left offset."""
    if not meta or 'trim' not in meta:
        return sprite
    trim = meta['trim']
    if trim.get('rotation') not in (None, '', 'None', 0):
        raise ValueError('Unsupported sprite packing rotation')
    try:
        w, h, tw, th, x, bottom = (math.floor(float(v) + .5) for v in (
            meta['width'], meta['height'], trim['width'], trim['height'], trim['x'], trim['bottom']))
    except (TypeError, OverflowError, KeyError) as exc:
        raise ValueError('Invalid sprite dimensions') from exc
    if not (0 < w <= 8192 and 0 < h <= 8192 and w*h <= 16_777_216 and
            0 < tw <= w and 0 < th <= h and 0 <= x <= w-tw and 0 <= bottom <= h-th):
        raise ValueError('Invalid sprite dimensions or offset')
    if sprite.size == (w, h):
        return sprite
    if sprite.size != (tw, th):
        raise ValueError('Sprite size does not match metadata')
    restored = Image.new('RGBA', (w, h))
    restored.paste(sprite, (x, h-bottom-th))
    return restored


def _axis(size, before, after, target):
    before = max(0, before) if math.isfinite(before) else 0
    after = max(0, after) if math.isfinite(after) else 0
    scale = min(1, size / (before + after or 1))
    before, after = before * scale, after * scale
    scale = min(1, target / (before + after or 1))
    return [0, before, size - after, size], [0, before * scale, target - after * scale, target]


def resize_sliced(sprite: Image.Image, target: tuple[int, int], meta: dict,
                  logical_size: tuple[float, float] | None = None) -> Image.Image:
    width, height = target
    border = meta["border"]
    source_width, source_height = meta["width"], meta["height"]
    if source_width <= 0 or source_height <= 0:
        return sprite.resize(target, Image.Resampling.BILINEAR)
    # Border widths are defined before the canvas is rounded to whole pixels.
    w, h = logical_size or target
    w, h = w if w > 0 else width, h if h > 0 else height
    sx, dx = _axis(source_width, border["left"], border["right"], w)
    sy, dy = _axis(source_height, border["top"], border["bottom"], h)
    dx = [value * width / w for value in dx]
    dy = [value * height / h for value in dy]
    sx = [value * sprite.width / source_width for value in sx]
    sy = [value * sprite.height / source_height for value in sy]
    def segment(src, dst, i):
        # Assign pixel centers to half-open intervals, retaining fractional UVs.
        a, b = dst[i:i+2]
        left, right = math.ceil(a-.5), math.ceil(b-.5)
        ratio = (src[i+1] - src[i]) / (b-a) if b > a else 0
        return left, right, src[i] + (left-a)*ratio, src[i] + (right-a)*ratio
    mesh = []
    for row in range(3):
        for col in range(3):
            x0, x1, u0, u1 = segment(sx, dx, col)
            y0, y1, v0, v1 = segment(sy, dy, row)
            box = (x0, y0, x1, y1)
            if box[2] <= box[0] or box[3] <= box[1]:
                continue
            # Equal source coordinates deliberately repeat the seam sample.
            quad = (u0, v0, u0, v1, u1, v1, u1, v0)
            mesh.append((box, quad))
    return sprite.transform(target, Image.Transform.MESH, mesh, Image.Resampling.BILINEAR)
