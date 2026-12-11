export type PreviewRect = { x: number; y: number; width: number; height: number };
export type PreviewPlacement = { x: number; y: number; matrix: [number, number, number, number] | null };
export type PreviewCrop = { crop: PreviewRect; scale: number; width: number; height: number };

/**
 * Pose rows are Canvas-centred Y-up: [a,b,c,d,tx,ty,...]. CSS draws them as
 * matrix(a,-b,-c,d) after positioning the box centre, matching poseStyle().
 */
export function elementPlacement(
  element: { x: number; y: number },
  pose: readonly [number, number, number, number, number, number, ...unknown[]] | undefined,
  canvasWidth: number,
  canvasHeight: number
): PreviewPlacement {
  if (!pose) return { x: element.x, y: element.y, matrix: null };
  const [a, b, c, d, tx, ty] = pose;
  const localX = element.x - canvasWidth / 2;
  const localY = canvasHeight / 2 - element.y;
  return {
    x: canvasWidth / 2 + a * localX + c * localY + tx,
    y: canvasHeight / 2 - (b * localX + d * localY + ty),
    matrix: [a, -b, -c, d]
  };
}

/** Stable bottom-to-top order: ties keep scene array order, like equal z-index DOM nodes. */
export function stableDrawOrder<T>(items: readonly T[], zOf: (item: T) => number): T[] {
  return items
    .map((item, index) => {
      const value = zOf(item);
      return { item, index, z: Number.isFinite(value) ? value : 0 };
    })
    .sort((left, right) => left.z - right.z || left.index - right.index)
    .map(({ item }) => item);
}

/**
 * Crop and downscale exactly like the existing canvas preview: the full canvas
 * never upscales, while an explicit region may upscale to maxSize. Returns the
 * rounded output size; callers draw with `scale` and the unrounded crop.
 */
export function computeCrop(
  canvasWidth: number,
  canvasHeight: number,
  region: PreviewRect | undefined,
  maxSize: number
): PreviewCrop {
  if (!(Number.isFinite(canvasWidth) && canvasWidth > 0 && Number.isFinite(canvasHeight) && canvasHeight > 0)) {
    throw new Error("canvas width and height must be positive numbers");
  }
  if (!(Number.isFinite(maxSize) && maxSize >= 1)) {
    throw new Error("maxSize must be a finite number of at least 1");
  }
  let crop: PreviewRect;
  if (region) {
    for (const key of ["x", "y", "width", "height"] as const) {
      if (!Number.isFinite(region[key])) throw new Error(`region.${key} must be a finite number`);
    }
    if (!(region.width > 0 && region.height > 0)) {
      throw new Error("region width and height must be positive");
    }
    const x = Math.min(Math.max(region.x, 0), canvasWidth);
    const y = Math.min(Math.max(region.y, 0), canvasHeight);
    const right = Math.min(Math.max(region.x + region.width, 0), canvasWidth);
    const bottom = Math.min(Math.max(region.y + region.height, 0), canvasHeight);
    if (right <= x || bottom <= y) throw new Error("region does not intersect the canvas");
    crop = { x, y, width: right - x, height: bottom - y };
  } else {
    crop = { x: 0, y: 0, width: canvasWidth, height: canvasHeight };
  }
  const scale = Math.min(region ? Number.POSITIVE_INFINITY : 1, maxSize / Math.max(crop.width, crop.height));
  return {
    crop,
    scale,
    width: Math.max(1, Math.round(crop.width * scale)),
    height: Math.max(1, Math.round(crop.height * scale))
  };
}

/** sample_spine_pose clamps to the clip end; render_preview follows the same rule. */
export function clampPreviewTime(time: number, duration: number): { time: number; duration: number; clamped: boolean } {
  if (!Number.isFinite(time) || time < 0) {
    throw new Error("time must be a non-negative finite number of seconds");
  }
  const end = Number.isFinite(duration) && duration > 0 ? duration : 0;
  return { time: Math.min(time, end), duration: end, clamped: time > end };
}

/** Tint slopes use sRGB channel multipliers, matching feComponentTransfer. */
export function colorChannels(color: string | undefined): [number, number, number] {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((color ?? "").trim());
  if (!match) return [1, 1, 1];
  let hex = match[1];
  if (hex.length === 3) hex = hex.split("").map((value) => value + value).join("");
  return [
    Number.parseInt(hex.slice(0, 2), 16) / 255,
    Number.parseInt(hex.slice(2, 4), 16) / 255,
    Number.parseInt(hex.slice(4, 6), 16) / 255
  ];
}

/** clip-path percentages from styles.css, expressed in box coordinates. */
export const SHAPE_POLYGONS: Readonly<Record<string, readonly (readonly [number, number])[]>> = {
  triangle: [[0.5, 0], [0, 1], [1, 1]],
  four_point_star: [[0.5, 0], [0.62, 0.38], [1, 0.5], [0.62, 0.62], [0.5, 1], [0.38, 0.62], [0, 0.5], [0.38, 0.38]],
  five_point_star: [[0.5, 0], [0.61, 0.35], [0.98, 0.35], [0.68, 0.57], [0.79, 0.92], [0.5, 0.71], [0.21, 0.92], [0.32, 0.57], [0.02, 0.35], [0.39, 0.35]]
};

export function shapePolygon(type: string, width: number, height: number): [number, number][] | null {
  const points = SHAPE_POLYGONS[type];
  if (!points) return null;
  return points.map(([x, y]) => [x * width, y * height] as [number, number]);
}
