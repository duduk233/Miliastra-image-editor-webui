import type { SceneDocument, SceneElement } from "./App";
import { selectionBounds, type SelectionRect } from "./editorSelection";
import { flattenLayers, layerIndex, layersOf, rootSelection } from "./sceneLayers";

export type LayerAlignmentMode =
  | "left"
  | "center"
  | "right"
  | "top"
  | "middle"
  | "bottom"
  | "horizontal"
  | "vertical";

export type LayerAlignmentItem = {
  rootId: string;
  leafIds: string[];
  bounds: SelectionRect;
  locked: boolean;
};

export type LayerAlignmentState = {
  /** Parent/child duplicates are collapsed by the editor's root-selection rule. */
  roots: string[];
  /** Roots with drawable leaves. Empty groups stay out of the geometry. */
  items: LayerAlignmentItem[];
  bounds: SelectionRect | null;
  /** An inherited lock on any selected root blocks every operation. */
  locked: boolean;
  canAlign: boolean;
  canDistribute: boolean;
};

function unionBounds(items: LayerAlignmentItem[]): SelectionRect | null {
  if (!items.length) return null;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { bounds } of items) {
    left = Math.min(left, bounds.x);
    top = Math.min(top, bounds.y);
    right = Math.max(right, bounds.x + bounds.width);
    bottom = Math.max(bottom, bounds.y + bounds.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Inspect the effective selection without mutating the scene. */
export function layerAlignmentState(scene: SceneDocument, ids: readonly string[]): LayerAlignmentState {
  const layers = layersOf(scene);
  const index = layerIndex(layers);
  const known = [...new Set(ids.filter(id => index.has(id)))];
  const roots = known.length ? rootSelection(layers, known) : [];
  const elements = new Map(scene.elements.map(element => [element.id, element]));
  const items = roots.flatMap<LayerAlignmentItem>(rootId => {
    const entry = index.get(rootId)!;
    const leafIds = entry.node.kind === "group" ? flattenLayers(entry.node.children) : [rootId];
    const bounds = selectionBounds(leafIds.flatMap(id => {
      const element = elements.get(id);
      return element ? [element] : [];
    }));
    return bounds ? [{ rootId, leafIds, bounds, locked: entry.locked }] : [];
  });
  const locked = roots.some(rootId => index.get(rootId)!.locked);
  return {
    roots,
    items,
    bounds: unionBounds(items),
    locked,
    canAlign: items.length >= 2 && !locked,
    canDistribute: items.length >= 3 && !locked
  };
}

type Delta = { dx: number; dy: number };
const EPSILON = 1e-9;

function alignmentDelta(mode: Exclude<LayerAlignmentMode, "horizontal" | "vertical">, item: SelectionRect, frame: SelectionRect): Delta {
  switch (mode) {
    case "left": return { dx: frame.x - item.x, dy: 0 };
    case "center": return { dx: frame.x + frame.width / 2 - (item.x + item.width / 2), dy: 0 };
    case "right": return { dx: frame.x + frame.width - (item.x + item.width), dy: 0 };
    case "top": return { dx: 0, dy: frame.y - item.y };
    case "middle": return { dx: 0, dy: frame.y + frame.height / 2 - (item.y + item.height / 2) };
    case "bottom": return { dx: 0, dy: frame.y + frame.height - (item.y + item.height) };
  }
}

function distributeDeltas(items: LayerAlignmentItem[], frame: SelectionRect, axis: "horizontal" | "vertical"): Map<string, Delta> {
  const horizontal = axis === "horizontal";
  const ordered = [...items].sort((a, b) => horizontal
    ? a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y || a.rootId.localeCompare(b.rootId)
    : a.bounds.y - b.bounds.y || a.bounds.x - b.bounds.x || a.rootId.localeCompare(b.rootId));
  const total = horizontal ? frame.width : frame.height;
  const extent = (item: LayerAlignmentItem) => horizontal ? item.bounds.width : item.bounds.height;
  const gap = (total - ordered.reduce((sum, item) => sum + extent(item), 0)) / (ordered.length - 1);
  const result = new Map<string, Delta>();
  let cursor = horizontal ? frame.x : frame.y;
  for (const item of ordered) {
    const start = horizontal ? item.bounds.x : item.bounds.y;
    const delta = cursor - start;
    result.set(item.rootId, horizontal ? { dx: delta, dy: 0 } : { dx: 0, dy: delta });
    cursor += extent(item) + gap;
  }
  return result;
}

/**
 * Move every selected root as one rigid unit. Group children share the same
 * delta, so their relative layout, rotation and animation bindings stay intact.
 */
export function alignLayers(scene: SceneDocument, ids: readonly string[], mode: LayerAlignmentMode): SceneDocument {
  const state = layerAlignmentState(scene, ids);
  if (state.locked || !state.bounds) return scene;
  const distribute = mode === "horizontal" || mode === "vertical";
  if (distribute ? !state.canDistribute : !state.canAlign) return scene;
  const deltas = distribute
    ? distributeDeltas(state.items, state.bounds, mode)
    : new Map(state.items.map(item => [item.rootId, alignmentDelta(mode, item.bounds, state.bounds!)]));
  const moves = new Map<string, Delta>();
  for (const item of state.items) {
    const delta = deltas.get(item.rootId);
    if (!delta || (Math.abs(delta.dx) < EPSILON && Math.abs(delta.dy) < EPSILON)) continue;
    for (const id of item.leafIds) moves.set(id, delta);
  }
  if (!moves.size) return scene;
  let changed = false;
  const elements: SceneElement[] = scene.elements.map(element => {
    const delta = moves.get(element.id);
    if (!delta || (Math.abs(delta.dx) < EPSILON && Math.abs(delta.dy) < EPSILON)) return element;
    changed = true;
    return { ...element, x: element.x + delta.dx, y: element.y + delta.dy };
  });
  return changed ? { ...scene, elements } : scene;
}
