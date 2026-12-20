import type { SpriteMeta } from "./imageLibrary";

export type ImageType = "basic" | "stretch";
export type SliceRegion = { source: number[]; target: number[] };

export function supportsImageStretch(meta: SpriteMeta | null | undefined): boolean {
  return Boolean(meta?.border && Object.values(meta.border).some((value) => Number.isFinite(value) && value > 0));
}

/** New library sprites show their stretch behavior immediately; unsliced axes keep native thickness. */
export function defaultLibraryImageSize(meta: SpriteMeta | null | undefined, fallback = 96): { width: number; height: number } {
  const width = meta && meta.width > 0 ? Math.round(meta.width) : fallback;
  const height = meta && meta.height > 0 ? Math.round(meta.height) : fallback;
  const positive = (value: number) => Number.isFinite(value) && value > 0;
  return {
    width: meta?.border && [meta.border.left, meta.border.right].some(positive) ? 136 : width,
    height: meta?.border && [meta.border.top, meta.border.bottom].some(positive) ? 96 : height
  };
}

/** Undefined metadata is still loading; a missing file or zero borders only permits Basic. */
export function resolveImageType(meta: SpriteMeta | null | undefined, requested?: ImageType): ImageType | undefined {
  if (meta === undefined) return requested;
  return supportsImageStretch(meta) ? requested ?? "stretch" : "basic";
}

/** Keep null in scene data; Lua and container-node GIA resolve it at export. */
export function resolveOptionalImageType(meta: SpriteMeta | null | undefined, requested: ImageType | null): ImageType | null {
  return requested === null ? null : resolveImageType(meta, requested) ?? requested;
}

export function normalizeImageElement<T extends { type: string; imageAssetId?: number; imageType?: ImageType }>(
  element: T, meta: SpriteMeta | null | undefined
): T {
  if (element.type !== "image") return element;
  const imageType = resolveImageType(meta, element.imageType);
  return imageType === element.imageType ? element : { ...element, imageType };
}

/** Sprite borders use scene units directly; small controls shrink both borders proportionally. */
function axis(size: number, before: number, after: number, target: number) {
  before = Number.isFinite(before) ? Math.max(0, before) : 0;
  after = Number.isFinite(after) ? Math.max(0, after) : 0;
  const sourceScale = Math.min(1, size / (before + after || 1));
  before *= sourceScale;
  after *= sourceScale;
  const targetScale = Math.min(1, target / (before + after || 1));
  return { source: [0, before, size - after, size], target: [0, before * targetScale, target - after * targetScale, target] };
}

export function sliceRegions(meta: SpriteMeta, width: number, height: number): SliceRegion[] {
  if (!(meta.width > 0 && meta.height > 0 && width > 0 && height > 0)) return [];
  const x = axis(meta.width, meta.border.left, meta.border.right, width);
  const y = axis(meta.height, meta.border.top, meta.border.bottom, height);
  const regions: SliceRegion[] = [];
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) {
    const target = [x.target[col], y.target[row], x.target[col + 1] - x.target[col], y.target[row + 1] - y.target[row]];
    if (target[2] <= 0 || target[3] <= 0) continue;
    regions.push({ source: [x.source[col], y.source[row], x.source[col + 1] - x.source[col], y.source[row + 1] - y.source[row]], target });
  }
  return regions;
}

/** Sample at pixel centers in logical coordinates, with premultiplied alpha across seams. */
const pixels = new WeakMap<HTMLImageElement, ImageData>();
export function rasterizeSlices(image: HTMLImageElement, meta: SpriteMeta, width: number, height: number,
  w = Math.max(1, Math.round(width)), h = Math.max(1, Math.round(height))) {
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  let input = pixels.get(image);
  if (!input) {
    const src = document.createElement("canvas");
    src.width = image.naturalWidth; src.height = image.naturalHeight;
    const source = src.getContext("2d")!;
    source.drawImage(image, 0, 0);
    input = source.getImageData(0, 0, src.width, src.height);
    pixels.set(image, input);
  }
  const lookup = (size: number, original: number, before: number, after: number, span: number, count: number) => {
    const { source, target } = axis(original, before, after, span);
    return Array.from({ length: count }, (_, i) => {
      const p = (i + .5) * span / count;
      const j = p < target[1] ? 0 : p < target[2] ? 1 : 2;
      const t = target[j+1] > target[j] ? (p-target[j]) / (target[j+1]-target[j]) : 0;
      const uv = Math.max(0, Math.min(size-1, (source[j] + t * (source[j+1]-source[j])) * size / original - .5));
      const a = Math.floor(uv);
      return [a, Math.min(size-1, a+1), uv-a];
    });
  };
  const { data, width: stride } = input, output = ctx.createImageData(w, h);
  const xs = lookup(stride, meta.width, meta.border.left, meta.border.right, width, w);
  const ys = lookup(input.height, meta.height, meta.border.top, meta.border.bottom, height, h);
  for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
    const [x0,x1,fx] = xs[x], [y0,y1,fy] = ys[y];
    const i = (y0*stride+x0)*4, j = (y0*stride+x1)*4, k = (y1*stride+x0)*4, l = (y1*stride+x1)*4;
    const a = data[i+3]*(1-fx)*(1-fy), b = data[j+3]*fx*(1-fy), c = data[k+3]*(1-fx)*fy, d = data[l+3]*fx*fy;
    const alpha = a+b+c+d, dest = (y*w+x)*4;
    output.data[dest+3] = Math.round(alpha);
    if (alpha) for (let q=0; q<3; q++) output.data[dest+q] = Math.round((data[i+q]*a+data[j+q]*b+data[k+q]*c+data[l+q]*d)/alpha);
  }
  ctx.putImageData(output, 0, 0);
  return canvas;
}
