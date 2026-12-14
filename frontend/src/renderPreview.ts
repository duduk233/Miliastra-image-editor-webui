/**
 * WebMCP render_preview kernel.
 *
 * Renders the current scene (optionally at an exact Spine time without moving
 * the editor playhead) into an offscreen canvas. The output follows the DOM
 * canvas: element masks, Pixel/Percentage feathering, progress fill, image
 * stretch, tint and pose affine/tint/opacity are composited here instead of
 * going through the backend PNG exporter.
 *
 * Known boundaries:
 * - Canvas-mask windows are a device/GIA setting and are not composited.
 * - Prefab thumbnails are fetched with CORS; when the host cannot be read the
 *   element is drawn as an ID placeholder and a warning is returned.
 * - Text layout approximates the browser's CSS line breaking.
 */

import type { SceneDocument, SceneElement, TextBoxSettings } from "./App";
import type { CanvasRegion, PreviewOptions } from "./webmcp";
import { compileSpine, poseLayers, sampleSpine, type Clip, type Pose } from "./spineMotion";
import { layerIndex, layersOf } from "./sceneLayers";
import { assetMaskUrl, loadSpriteMeta, type SpriteMeta } from "./imageLibrary";
import { loadMaskAsset, type MaskAsset } from "./maskAssets";
import { createMaskPreview, maskPreviewBounds, type MaskPreview } from "./maskPreview";
import { luaMaskOf, type LuaMask } from "./luaMask";
import { rasterSliceRegions, supportsImageStretch } from "./imageStretch";
import { isBasicMask } from "./maskShapes";
import { getPrefabInfo } from "./prefabLibrary";
import { DEFAULT_TEXTBOX, textBoxOf, parseRichText } from './textBox';
import { rotationMatrix } from './rotation';
import { elementNearClip } from './depthClip';
import {
  clampPreviewTime,
  colorChannels,
  computeCrop,
  elementPlacement,
  shapePolygon,
  stableDrawOrder,
  type PreviewPlacement
} from "./renderPreviewGeometry";

export type PreviewRenderResult = {
  ok: true;
  dataUrl: string;
  width: number;
  height: number;
  region: CanvasRegion;
  time?: number;
  duration?: number;
  animated?: boolean;
  warnings?: string[];
};

const FONT_STACK = '"HYWenHei-85W", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
const SPRITE_TIMEOUT_MS = 20000;
const PREFAB_TIMEOUT_MS = 5000;
const IMAGE_TIMEOUT_MS = 15000;
const MAX_LOCAL_DIMENSION = 4096;
const MAX_LOCAL_SCALE = 4;

const spriteImages = new Map<number, Promise<HTMLImageElement>>();
const dataImages = new Map<string, Promise<HTMLImageElement>>();

type PrefabTexture = { image: HTMLImageElement | null };

type TextureSet = {
  images: Map<number, HTMLImageElement>;
  metas: Map<number, SpriteMeta | null>;
  maskAssets: Map<number, MaskAsset>;
  prefabs: Map<number, PrefabTexture>;
  /** Parsed luaMask per element id; null when the element has no mask data. */
  maskValues: Map<string, LuaMask | null>;
};

type DrawJob = {
  element: SceneElement;
  pose?: Pose;
  mask: LuaMask | null;
  fill: boolean;
  opacity: number;
  poseTint: [number, number, number] | null;
  placement: PreviewPlacement;
  z: number;
  maskImage?: HTMLImageElement;
};

type TextPiece = { text: string; size: number; color: string; rich: boolean; italic: boolean };
type TextRun = TextPiece & { width: number };
type TextLine = { runs: TextRun[]; width: number; ascent: number; height: number };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
}

/** Canvas silently ignores an invalid fillStyle; resolve it before drawing. */
function safeColor(value: unknown, fallback = "#ffffff"): string {
  if (typeof value === "string" && value) {
    try {
      if (typeof CSS === "undefined" || !CSS.supports || CSS.supports("color", value)) return value;
    } catch {
      // An unsupported color parser falls back below.
    }
  }
  return fallback;
}

function elementLabel(element: SceneElement): string {
  return element.name ? `${element.name} (${element.id})` : element.id;
}

function fontFor(size: number, italic: boolean): string {
  return `${italic ? "italic " : ""}${Math.max(1, size)}px ${FONT_STACK}`;
}

/** Same-origin proxy: OSS sprites have no CORS headers and would taint the canvas. */
function loadSpriteImage(imageId: number): Promise<HTMLImageElement> {
  const cached = spriteImages.get(imageId);
  if (cached) return cached;
  const request = new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    const timer = window.setTimeout(() => {
      image.src = "";
      reject(new Error(`timed out after ${SPRITE_TIMEOUT_MS / 1000}s`));
    }, SPRITE_TIMEOUT_MS);
    image.onload = () => {
      window.clearTimeout(timer);
      resolve(image);
    };
    image.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error("image request failed"));
    };
    image.src = assetMaskUrl(imageId);
  }).catch((error: unknown) => {
    spriteImages.delete(imageId);
    throw error;
  });
  spriteImages.set(imageId, request);
  if (spriteImages.size > 64) {
    const oldest = spriteImages.keys().next().value;
    if (oldest !== undefined) spriteImages.delete(oldest);
  }
  return request;
}

function loadDataUrlImage(cssUrl: string): Promise<HTMLImageElement> {
  const match = /^url\((['"]?)(.*)\1\)$/.exec(cssUrl);
  const url = match ? match[2] : cssUrl;
  const cached = dataImages.get(url);
  if (cached) return cached;
  const request = new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    const timer = window.setTimeout(() => {
      image.src = "";
      reject(new Error("data URL image timed out"));
    }, IMAGE_TIMEOUT_MS);
    image.onload = () => {
      window.clearTimeout(timer);
      resolve(image);
    };
    image.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error("data URL image could not be decoded"));
    };
    image.src = url;
  }).catch((error: unknown) => {
    dataImages.delete(url);
    throw error;
  });
  dataImages.set(url, request);
  if (dataImages.size > 8) {
    const oldest = dataImages.keys().next().value;
    if (oldest !== undefined) dataImages.delete(oldest);
  }
  return request;
}

/** A cross-origin thumbnail only loads when the host explicitly allows canvas reads. */
function loadCorsImage(url: string): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    const timer = window.setTimeout(() => {
      image.src = "";
      reject(new Error("timed out"));
    }, IMAGE_TIMEOUT_MS);
    image.onload = () => {
      window.clearTimeout(timer);
      resolve(image);
    };
    image.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error("cross-origin texture is not readable"));
    };
    image.src = url;
  });
}

async function preparePrefab(prefabId: number, warnings: string[]): Promise<PrefabTexture> {
  try {
    const info = await Promise.race([
      getPrefabInfo(prefabId),
      new Promise<never>((_, reject) =>
        window.setTimeout(() => reject(new Error("catalog lookup timed out")), PREFAB_TIMEOUT_MS)
      )
    ]);
    if (!info.imageUrl) {
      warnings.push(`Prefab ${prefabId}: the catalog has no thumbnail; drew a placeholder with the ID.`);
      return { image: null };
    }
    const image = await Promise.race([
      loadCorsImage(info.imageUrl),
      new Promise<never>((_, reject) =>
        window.setTimeout(() => reject(new Error("thumbnail load timed out")), PREFAB_TIMEOUT_MS)
      )
    ]);
    return { image };
  } catch (error) {
    warnings.push(
      `Prefab ${prefabId}: thumbnail cannot be drawn (${messageOf(error)}); drew a placeholder with the ID.`
    );
    return { image: null };
  }
}

async function preloadTextures(elements: readonly SceneElement[], warnings: string[]): Promise<TextureSet> {
  const textures: TextureSet = {
    images: new Map(),
    metas: new Map(),
    maskAssets: new Map(),
    prefabs: new Map(),
    maskValues: new Map()
  };
  const imageIds = new Set<number>();
  const stretchIds = new Set<number>();
  const maskIds = new Set<number>();
  const prefabIds = new Set<number>();

  for (const element of elements) {
    let mask: LuaMask | null = null;
    if (element.luaMask) {
      try {
        mask = luaMaskOf(element.luaMask);
      } catch (error) {
        throw new Error(`renderPreview: element "${elementLabel(element)}" has an invalid luaMask: ${messageOf(error)}`);
      }
    }
    textures.maskValues.set(element.id, mask);
    if (mask?.enabled && !isBasicMask(mask.imageId)) maskIds.add(mask.imageId);

    if (element.type === "image") {
      const imageId = element.imageAssetId;
      if (typeof imageId === "number" && Number.isFinite(imageId) && imageId > 0) {
        imageIds.add(imageId);
        if (element.imageType === "stretch") stretchIds.add(imageId);
      }
    } else if (element.type === "prefab") {
      const prefabId = element.prefabId;
      if (typeof prefabId === "number" && Number.isFinite(prefabId) && prefabId > 0) {
        prefabIds.add(prefabId);
      }
    }
  }

  const tasks: Promise<void>[] = [];
  for (const imageId of imageIds) {
    tasks.push(
      loadSpriteImage(imageId)
        .then((image) => {
          textures.images.set(imageId, image);
        })
        .catch((error: unknown) => {
          throw new Error(`renderPreview: sprite ${imageId} could not be loaded: ${messageOf(error)}`);
        })
    );
  }
  for (const imageId of stretchIds) {
    tasks.push(
      loadSpriteMeta(imageId)
        .then((meta) => {
          textures.metas.set(imageId, meta);
        })
        .catch((error: unknown) => {
          textures.metas.set(imageId, null);
          warnings.push(`Sprite ${imageId}: metadata unavailable (${messageOf(error)}); Basic scaling is used.`);
        })
    );
  }
  for (const maskId of maskIds) {
    tasks.push(
      loadMaskAsset(maskId)
        .then((asset) => {
          textures.maskAssets.set(maskId, asset);
        })
        .catch((error: unknown) => {
          throw new Error(`renderPreview: mask image ${maskId} could not be loaded: ${messageOf(error)}`);
        })
    );
  }
  for (const prefabId of prefabIds) {
    tasks.push(preparePrefab(prefabId, warnings).then((texture) => {
      textures.prefabs.set(prefabId, texture);
    }));
  }

  await Promise.all(tasks);
  return textures;
}

function localPixelScale(bounds: { width: number; height: number }, renderScale: number): number {
  const dimension = Math.max(1, Math.abs(bounds.width), Math.abs(bounds.height));
  return Math.max(1 / 64, Math.min(renderScale, MAX_LOCAL_SCALE, MAX_LOCAL_DIMENSION / dimension));
}

function applyCanvasTint(canvas: HTMLCanvasElement, channels: readonly [number, number, number]): void {
  const context = canvas.getContext("2d");
  if (!context) return;
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const data = image.data;
  for (let index = 0; index < data.length; index += 4) {
    data[index] = Math.round(data[index] * channels[0]);
    data[index + 1] = Math.round(data[index + 1] * channels[1]);
    data[index + 2] = Math.round(data[index + 2] * channels[2]);
  }
  context.putImageData(image, 0, 0);
}

function drawSprite(
  context: CanvasRenderingContext2D,
  image: HTMLImageElement,
  meta: SpriteMeta | null | undefined,
  stretch: boolean,
  width: number,
  height: number
): void {
  if (!(width > 0 && height > 0)) return;
  context.save();
  context.translate(-width / 2, -height / 2);
  context.imageSmoothingEnabled = true;
  if (stretch && meta && supportsImageStretch(meta)) {
    context.imageSmoothingQuality = "low";
    for (const { source, target } of rasterSliceRegions(meta, width, height, image.naturalWidth, image.naturalHeight)) {
      context.drawImage(image, source[0], source[1], source[2], source[3], target[0], target[1], target[2], target[3]);
    }
  } else {
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, width, height);
  }
  context.restore();
}

function drawTintedImage(
  context: CanvasRenderingContext2D,
  draw: (target: CanvasRenderingContext2D) => void,
  width: number,
  height: number,
  channels: readonly [number, number, number],
  pixelScale: number
): void {
  if (!(width > 0 && height > 0)) return;
  const dimension = Math.max(1, width, height);
  const scale = Math.max(1 / 64, Math.min(pixelScale, MAX_LOCAL_SCALE, MAX_LOCAL_DIMENSION / dimension));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(width * scale));
  canvas.height = Math.max(1, Math.ceil(height * scale));
  const target = canvas.getContext("2d");
  if (!target) throw new Error("renderPreview: Canvas 2D context is unavailable");
  target.scale(scale, scale);
  draw(target);
  applyCanvasTint(canvas, channels);
  context.drawImage(canvas, -width / 2, -height / 2, width, height);
}

function drawShape(
  context: CanvasRenderingContext2D,
  type: string,
  color: string,
  width: number,
  height: number
): void {
  context.fillStyle = safeColor(color);
  if (type === "ellipse") {
    context.beginPath();
    context.ellipse(0, 0, Math.abs(width) / 2, Math.abs(height) / 2, 0, 0, Math.PI * 2);
    context.fill();
    return;
  }
  if (type === "ring") {
    // radial-gradient(closest-side, transparent 79.5%, color 80.5%, color 100%, transparent 100%)
    const ringColor = safeColor(color);
    context.save();
    context.scale(Math.abs(width) / 2, Math.abs(height) / 2);
    const gradient = context.createRadialGradient(0, 0, 0, 0, 0, 1);
    gradient.addColorStop(0, "transparent");
    gradient.addColorStop(0.795, "transparent");
    gradient.addColorStop(0.805, ringColor);
    gradient.addColorStop(1, ringColor);
    context.fillStyle = gradient;
    context.beginPath();
    context.arc(0, 0, 1, 0, Math.PI * 2);
    context.fill();
    context.restore();
    return;
  }
  const points = shapePolygon(type, width, height);
  if (points) {
    context.beginPath();
    for (const [index, [x, y]] of points.entries()) {
      if (index === 0) context.moveTo(x - width / 2, y - height / 2);
      else context.lineTo(x - width / 2, y - height / 2);
    }
    context.closePath();
    context.fill();
    return;
  }
  context.fillRect(-width / 2, -height / 2, width, height);
}

function textPieces(box: TextBoxSettings): TextPiece[] {
  const defaultSize = Number.isFinite(box.fontSize) && box.fontSize > 0 ? box.fontSize : DEFAULT_TEXTBOX.fontSize;
  const defaultColor = safeColor(box.textColor, DEFAULT_TEXTBOX.textColor);
  return parseRichText(box.text || " ").map((span) => ({
    text: span.text,
    size: span.size && span.size > 0 ? span.size : defaultSize,
    color: span.color ?? defaultColor,
    rich: span.color !== undefined,
    italic: span.italic
  }));
}

function blankLine(defaultSize: number): TextLine {
  const size = Math.max(1, Number.isFinite(defaultSize) ? defaultSize : DEFAULT_TEXTBOX.fontSize);
  return { runs: [], width: 0, ascent: size * 0.9, height: size * 1.2 };
}

/** Approximates CSS pre-wrap + word-break: break-word with per-span fonts. */
function layoutText(
  context: CanvasRenderingContext2D,
  pieces: readonly TextPiece[],
  maxWidth: number,
  defaultSize: number
): TextLine[] {
  const lines: TextLine[] = [];
  let line = blankLine(defaultSize);
  const flush = () => {
    lines.push(line);
    line = blankLine(defaultSize);
  };
  const measure = (text: string, piece: TextPiece) => {
    context.font = fontFor(piece.size, piece.italic);
    return context.measureText(text).width;
  };
  const push = (text: string, width: number, piece: TextPiece) => {
    line.runs.push({ ...piece, text, width });
    line.width += width;
    line.height = Math.max(line.height, piece.size * 1.2);
    line.ascent = Math.max(line.ascent, piece.size * 0.9);
  };
  const addToken = (text: string, piece: TextPiece) => {
    const width = measure(text, piece);
    if (/^\s+$/.test(text)) {
      if (line.width > 0 && line.width + width > maxWidth) {
        flush();
        return;
      }
      push(text, width, piece);
      return;
    }
    if (line.width > 0 && line.width + width > maxWidth) flush();
    if (maxWidth > 0 && width > maxWidth) {
      for (const char of Array.from(text)) {
        const charWidth = measure(char, piece);
        if (line.width > 0 && line.width + charWidth > maxWidth) flush();
        push(char, charWidth, piece);
      }
      return;
    }
    push(text, width, piece);
  };

  for (const piece of pieces) {
    const withNewlines = piece.text.split("\n");
    withNewlines.forEach((segment, index) => {
      if (segment) {
        for (const token of segment.split(/(\s+)/)) {
          if (token) addToken(token, piece);
        }
      }
      if (index < withNewlines.length - 1) flush();
    });
  }
  lines.push(line);
  return lines;
}

function drawTextBox(
  context: CanvasRenderingContext2D,
  box: TextBoxSettings,
  width: number,
  height: number
): void {
  if (!(width > 0 && height > 0)) return;
  context.save();
  context.beginPath();
  context.rect(-width / 2, -height / 2, width, height);
  context.clip();

  if (clamp01(box.bgOpacity) > 0) {
    context.save();
    context.globalAlpha = context.globalAlpha * clamp01(box.bgOpacity);
    context.fillStyle = safeColor(box.bgColor);
    context.fillRect(-width / 2, -height / 2, width, height);
    context.restore();
  }

  const paddingX = 6;
  const paddingY = 4;
  const contentWidth = Math.max(0, width - paddingX * 2);
  const contentHeight = Math.max(0, height - paddingY * 2);
  const lines = layoutText(context, textPieces(box), contentWidth, box.fontSize);
  const totalHeight = lines.reduce((sum, line) => sum + line.height, 0);

  let y = -height / 2 + paddingY;
  if (box.alignV === "middle") y += (contentHeight - totalHeight) / 2;
  else if (box.alignV === "bottom") y += contentHeight - totalHeight;

  context.textAlign = "left";
  context.textBaseline = "alphabetic";
  for (const line of lines) {
    let x = -width / 2 + paddingX;
    if (box.alignH === "center") x += (contentWidth - line.width) / 2;
    else if (box.alignH === "right") x += contentWidth - line.width;
    const baseline = y + line.ascent;
    for (const run of line.runs) {
      context.font = fontFor(run.size, run.italic);
      if (box.outlineEnabled) {
        context.save();
        context.globalAlpha = context.globalAlpha * clamp01(box.outlineOpacity);
        context.strokeStyle = safeColor(box.outlineColor, DEFAULT_TEXTBOX.outlineColor);
        context.lineWidth = 1;
        context.lineJoin = "round";
        context.strokeText(run.text, x, baseline);
        context.restore();
      }
      context.save();
      context.globalAlpha = context.globalAlpha * (run.rich ? 1 : clamp01(box.textOpacity));
      context.fillStyle = safeColor(run.color, DEFAULT_TEXTBOX.textColor);
      context.fillText(run.text, x, baseline);
      context.restore();
      x += run.width;
    }
    y += line.height;
  }
  context.restore();
}

function drawImageElement(
  context: CanvasRenderingContext2D,
  element: SceneElement,
  textures: TextureSet,
  pixelScale: number,
  warnings: string[]
): void {
  const imageId = element.imageAssetId;
  if (typeof imageId !== "number" || !Number.isFinite(imageId) || imageId <= 0) {
    warnings.push(`Image element "${elementLabel(element)}" has no imageAssetId; skipped.`);
    return;
  }
  const image = textures.images.get(imageId);
  if (!image) {
    throw new Error(`renderPreview: sprite ${imageId} is not loaded for element "${elementLabel(element)}"`);
  }
  const meta = textures.metas.get(imageId);
  const stretch = element.imageType === "stretch";
  const width = element.width;
  const height = element.height;
  const tinted = Boolean(element.imageTint && (element.color ?? "#ffffff").toLowerCase() !== "#ffffff");
  if (stretch && meta && !supportsImageStretch(meta)) {
    warnings.push(`Sprite ${imageId}: no stretch borders; Basic scaling is used.`);
  }
  if (tinted) {
    const channels = colorChannels(element.color);
    drawTintedImage(
      context,
      (target) => drawSprite(target, image, meta, stretch, width, height),
      width,
      height,
      channels,
      pixelScale
    );
  } else {
    drawSprite(context, image, meta, stretch, width, height);
  }
}

function drawPrefabElement(
  context: CanvasRenderingContext2D,
  element: SceneElement,
  textures: TextureSet,
  pixelScale: number,
  warnings: string[]
): void {
  const prefabId = element.prefabId;
  if (typeof prefabId !== "number" || !Number.isFinite(prefabId) || prefabId <= 0) {
    warnings.push(`Prefab element "${elementLabel(element)}" has no prefabId; skipped.`);
    return;
  }
  const prepared = textures.prefabs.get(prefabId);
  const width = element.width;
  const height = element.height;
  if (prepared?.image) {
    const tinted = (element.color ?? "#ffffff").toLowerCase() !== "#ffffff";
    if (tinted) {
      const channels = colorChannels(element.color);
      drawTintedImage(context, (target) => drawSprite(target, prepared.image!, null, false, width, height),
        width, height, channels, pixelScale);
    } else {
      drawSprite(context, prepared.image, null, false, width, height);
    }
    return;
  }
  context.save();
  context.fillStyle = "#64748b";
  context.font = `400 11px ${FONT_STACK}`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(String(prefabId), 0, 0);
  context.restore();
}

/** Clip the current local face before content is drawn. */
function applyNearClip(context: CanvasRenderingContext2D, element: SceneElement): boolean {
  const clip = elementNearClip(element);
  if (clip.status === "empty") return false;
  if (clip.status === "partial") {
    context.beginPath();
    clip.polygon.forEach(([x, y], index) => {
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    });
    context.closePath();
    context.clip();
  }
  return true;
}

/** Content is drawn around (0,0); callers apply rotation and box scale. */
function drawElementContent(
  context: CanvasRenderingContext2D,
  element: SceneElement,
  textures: TextureSet,
  pixelScale: number,
  warnings: string[]
): void {
  const width = element.width;
  const height = element.height;
  if (element.type === "textbox") {
    const box = textBoxOf(element);
    const scaleX = Number.isFinite(box.scaleX) && box.scaleX !== 0 ? box.scaleX : 1;
    const scaleY = Number.isFinite(box.scaleY) && box.scaleY !== 0 ? box.scaleY : 1;
    context.save();
    context.scale(scaleX, scaleY);
    if (applyNearClip(context, element)) drawTextBox(context, box, width, height);
    context.restore();
    return;
  }
  if (!applyNearClip(context, element)) return;
  if (element.type === "image") {
    drawImageElement(context, element, textures, pixelScale, warnings);
    return;
  }
  if (element.type === "prefab") {
    drawPrefabElement(context, element, textures, pixelScale, warnings);
    return;
  }
  drawShape(context, element.type, element.color, width, height);
}

function drawPreparedElement(
  context: CanvasRenderingContext2D,
  job: DrawJob,
  textures: TextureSet,
  renderScale: number,
  warnings: string[]
): void {
  const { element } = job;
  const matrix = rotationMatrix(element);
  const localMask = job.mask?.enabled ? job.mask : null;
  const needsLocal = Boolean(localMask) || Boolean(job.poseTint);

  if (!needsLocal) {
    context.save();
    context.globalAlpha = clamp01(job.opacity);
    context.translate(job.placement.x, job.placement.y);
    if (job.placement.matrix) {
      const [a, b, c, d] = job.placement.matrix;
      context.transform(a, b, c, d, 0, 0);
    }
    context.transform(matrix.a, matrix.b, matrix.c, matrix.d, 0, 0);
    drawElementContent(context, element, textures, renderScale, warnings);
    context.restore();
    return;
  }

  const bounds = maskPreviewBounds(element);
  const scale = localPixelScale(bounds, renderScale);
  const layer = document.createElement("canvas");
  layer.width = Math.max(1, Math.ceil(bounds.width * scale));
  layer.height = Math.max(1, Math.ceil(bounds.height * scale));
  const layerContext = layer.getContext("2d");
  if (!layerContext) throw new Error("renderPreview: Canvas 2D context is unavailable");

  layerContext.setTransform(scale, 0, 0, scale, 0, 0);
  layerContext.translate(bounds.width / 2, bounds.height / 2);
  layerContext.transform(matrix.a, matrix.b, matrix.c, matrix.d, 0, 0);
  drawElementContent(layerContext, element, textures, scale, warnings);

  if (localMask) {
    if (!job.maskImage) {
      throw new Error(`renderPreview: mask image is missing for element "${elementLabel(element)}"`);
    }
    layerContext.setTransform(1, 0, 0, 1, 0, 0);
    layerContext.globalCompositeOperation = "destination-in";
    layerContext.drawImage(job.maskImage, 0, 0, layer.width, layer.height);
    layerContext.globalCompositeOperation = "source-over";
  }
  if (job.poseTint) applyCanvasTint(layer, job.poseTint);

  context.save();
  context.globalAlpha = clamp01(job.opacity);
  context.translate(job.placement.x, job.placement.y);
  if (job.placement.matrix) {
    const [a, b, c, d] = job.placement.matrix;
    context.transform(a, b, c, d, 0, 0);
  }
  context.drawImage(layer, -bounds.width / 2, -bounds.height / 2, bounds.width, bounds.height);
  context.restore();
}

/**
 * Render the scene, optionally at a Spine time.
 *
 * @param scene Editor scene document (the same shape WebMCP tools receive).
 * @param options PreviewOptions plus an optional exact `time` in seconds.
 * @throws Error when the scene cannot be rendered accurately.
 */
export async function renderPreview(
  scene: SceneDocument,
  options: PreviewOptions & { time?: number }
): Promise<PreviewRenderResult> {
  if (typeof document === "undefined" || typeof document.createElement !== "function") {
    throw new Error("renderPreview requires a browser document");
  }
  if (!scene || typeof scene !== "object") throw new Error("renderPreview: scene must be an object");
  if (!scene.canvas || typeof scene.canvas !== "object") {
    throw new Error("renderPreview: scene.canvas is required");
  }
  if (!Array.isArray(scene.elements)) throw new Error("renderPreview: scene.elements must be an array");
  if (!options || typeof options !== "object") throw new Error("renderPreview: options are required");

  const canvasWidth = scene.canvas.width;
  const canvasHeight = scene.canvas.height;
  if (!(Number.isFinite(canvasWidth) && canvasWidth > 0 && Number.isFinite(canvasHeight) && canvasHeight > 0)) {
    throw new Error("renderPreview: scene.canvas width and height must be positive numbers");
  }
  const format = options.format ?? "png";
  if (format !== "png" && format !== "jpeg") {
    throw new Error('renderPreview: format must be "png" or "jpeg"');
  }
  const maxSize = options.maxSize ?? 512;
  const quality = Number.isFinite(options.quality) ? clamp01(options.quality) : 0.92;
  const preview = computeCrop(canvasWidth, canvasHeight, options.region, maxSize);
  const warnings: string[] = [];

  let elements: SceneElement[];
  let layers: ReturnType<typeof layersOf>;
  try {
    layers = layersOf(scene);
    const index = layerIndex(layers);
    const missing = scene.elements.filter((element) => !index.has(element.id));
    if (missing.length) {
      const listed = missing.slice(0, 3).map((element) => element.id).join(", ");
      const more = missing.length > 3 ? ` and ${missing.length - 3} more` : "";
      throw new Error(`layer tree is missing element(s): ${listed}${more}`);
    }
    elements = scene.elements.filter(e => index.get(e.id)?.visible && !(e.type==='textbox' && e.textBox?.visible===false));
    if (elements.some(e=>e.type==='textbox')) warnings.push('Canvas text wrapping and font metrics may differ from the editor.');
  } catch (error) {
    throw new Error(`renderPreview: ${messageOf(error)}`);
  }
  for (const element of elements) {
    if (!Number.isFinite(element.x) || !Number.isFinite(element.y)) {
      throw new Error(`renderPreview: element "${elementLabel(element)}" has a non-finite position`);
    }
    if (!Number.isFinite(element.width) || !Number.isFinite(element.height) || element.width <= 0 || element.height <= 0) {
      throw new Error(`renderPreview: element "${elementLabel(element)}" must have positive width and height`);
    }
    for (const [name, value] of [
      ["rotation", element.rotation],
      ["rotationX", element.rotationX ?? 0],
      ["rotationY", element.rotationY ?? 0]
    ] as const) {
      if (!Number.isFinite(value)) {
        throw new Error(`renderPreview: element "${elementLabel(element)}" has a non-finite ${name}`);
      }
    }
  }

  const timeRequested = options.time !== undefined && options.time !== null;
  if (timeRequested && (typeof options.time !== "number" || !Number.isFinite(options.time) || options.time < 0)) {
    throw new Error("renderPreview: time must be a non-negative finite number of seconds");
  }

  const clipPromise: Promise<Clip | null> = scene.spine && timeRequested
    ? compileSpine(scene, scene.spine).catch((error: unknown) => {
        throw new Error(`renderPreview: failed to compile the Spine animation: ${messageOf(error)}`);
      })
    : Promise.resolve(null);

  const [textures, clip] = await Promise.all([preloadTextures(elements, warnings), clipPromise]);

  let poses: Pose[] = [];
  let appliedTime: number | undefined;
  let duration: number | undefined;
  if (clip) {
    try {
      const clamped = clampPreviewTime(options.time as number, clip.duration);
      appliedTime = clamped.time;
      duration = clamped.duration;
      if (clamped.clamped) {
        warnings.push(`Time ${options.time}s exceeds the ${clamped.duration}s clip; rendered the last frame.`);
      }
      poses = sampleSpine(clip, appliedTime);
    } catch (error) {
      throw new Error(`renderPreview: ${messageOf(error)}`);
    }
  } else if (timeRequested) {
    warnings.push("Scene has no bound Spine animation; time was ignored.");
  }

  const canvasMask = scene.canvas.mask;
  if (
    canvasMask?.enabled &&
    (canvasMask.width != null || canvasMask.height != null || canvasMask.x !== 0 || canvasMask.y !== 0)
  ) {
    warnings.push("Canvas mask window is a device/GIA setting and is not composited into this preview.");
  }

  try {
    if (document.fonts) {
      await Promise.race([
        document.fonts.ready,
        new Promise<void>((resolve) => window.setTimeout(resolve, 3000))
      ]);
    }
  } catch {
    // Font loading is best-effort; Canvas falls back through the font stack.
  }

  const leaves = clip ? poseLayers(layers, clip.ids, poses) : null;
  const fillLeaves = new Set<string>(clip ? Object.values(clip.fills ?? {}).flat() : []);
  const jobs: DrawJob[] = [];
  for (const element of elements) {
    const leaf = leaves?.get(element.id);
    const poseIndex = leaf?.index;
    const pose = poseIndex !== undefined ? poses[poseIndex] : undefined;
    if (pose && pose[10] === false) continue;
    const clipId = clip && poseIndex !== undefined ? clip.ids[poseIndex] : undefined;
    const fillIds = clipId !== undefined ? clip?.fills?.[clipId] : undefined;
    const fillGroup = Boolean(fillIds?.length);
    const fill = fillGroup && Boolean(element.luaMask) && fillLeaves.has(element.id);
    const elementOpacity = element.type==='textbox' ? 1 : element.opacity ?? 1;
    const poseAlpha = pose ? pose[9] : 1;
    jobs.push({
      element,
      pose,
      mask: textures.maskValues.get(element.id) ?? null,
      fill,
      opacity: clamp01(elementOpacity * (fillGroup ? 1 : poseAlpha)),
      poseTint: pose && (pose[6] !== 1 || pose[7] !== 1 || pose[8] !== 1)
        ? ([pose[6], pose[7], pose[8]] as [number, number, number])
        : null,
      placement: elementPlacement(element, pose, canvasWidth, canvasHeight),
      z: leaves ? leaf?.z ?? element.zIndex ?? 0 : element.zIndex ?? 0
    });
  }
  const ordered = stableDrawOrder(jobs, (job) => job.z);

  await Promise.all(
    ordered.map(async (job) => {
      if (!job.mask?.enabled) return;
      const effectiveMask: LuaMask = job.fill && job.pose
        ? { ...job.mask, fillAmount: job.pose[9] }
        : job.mask;
      const asset = isBasicMask(effectiveMask.imageId)
        ? undefined
        : textures.maskAssets.get(effectiveMask.imageId);
      if (!isBasicMask(effectiveMask.imageId) && !asset) {
        throw new Error(
          `renderPreview: mask image ${effectiveMask.imageId} is not loaded for element "${elementLabel(job.element)}"`
        );
      }
      const parentScale = job.pose
        ? { x: Math.hypot(job.pose[0], job.pose[1]), y: Math.hypot(job.pose[2], job.pose[3]) }
        : undefined;
      let maskPreview: MaskPreview | null = null;
      try {
        maskPreview = createMaskPreview(job.element, effectiveMask, asset, false, parentScale);
      } catch (error) {
        throw new Error(
          `renderPreview: element "${elementLabel(job.element)}" mask preview failed: ${messageOf(error)}`
        );
      }
      if (!maskPreview) {
        throw new Error(`renderPreview: element "${elementLabel(job.element)}" mask preview is unavailable`);
      }
      job.maskImage = await loadDataUrlImage(maskPreview.image);
    })
  );

  const output = document.createElement("canvas");
  output.width = preview.width;
  output.height = preview.height;
  const context = output.getContext("2d");
  if (!context) throw new Error("renderPreview: Canvas 2D context is unavailable");
  if (format === "jpeg") {
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, preview.width, preview.height);
  }
  context.setTransform(
    preview.scale,
    0,
    0,
    preview.scale,
    -preview.crop.x * preview.scale,
    -preview.crop.y * preview.scale
  );
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";

  for (const job of ordered) drawPreparedElement(context, job, textures, preview.scale, warnings);

  let dataUrl: string;
  try {
    dataUrl = output.toDataURL(`image/${format}`, quality);
  } catch (error) {
    throw new Error(`renderPreview: could not encode the canvas: ${messageOf(error)}`);
  }

  const uniqueWarnings = [...new Set(warnings)];
  return {
    ok: true,
    dataUrl,
    width: preview.width,
    height: preview.height,
    region: {
      x: preview.crop.x,
      y: preview.crop.y,
      width: preview.crop.width,
      height: preview.crop.height
    },
    ...(clip
      ? { time: appliedTime, duration, animated: true }
      : {}),
    ...(uniqueWarnings.length ? { warnings: uniqueWarnings } : {})
  };
}
