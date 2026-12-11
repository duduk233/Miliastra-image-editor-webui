import type { SceneDocument, SceneElement } from "./App";
import { layerIndex, layersOf, type LayerNode } from "./sceneLayers";

/**
 * Layer-tree view model. It intentionally keeps DOM, React and i18n out so the
 * search, filtering and drop rules stay testable in Node.
 */

export type LayerFilter = "all" | "group" | "locked" | "hidden" | "animated" | "masked" | "changed";
export type DropZone = "above" | "inside" | "below";

export type LayerRowMeta = {
  id: string;
  depth: number;
  parentId: string | null;
  /** Next sibling in storage order (back-to-front); used for an "above" insertion. */
  nextSiblingId: string | null;
  isGroup: boolean;
  name: string;
  count: number;
  ownVisible: boolean;
  ownLocked: boolean;
  visible: boolean;
  locked: boolean;
  animated: boolean;
  masked: boolean;
  maskCount: number;
  changed: boolean;
  aiScope: boolean;
  /** True when this node or one of its descendants is a Spine-bound group. */
  subtreeBound: boolean;
  /** True when an ancestor is a Spine-bound group. */
  boundAncestor: boolean;
  search: string;
  textPreview: string;
  node: LayerNode;
  element?: SceneElement;
};

export type LayerRowOptions = {
  changedIds?: ReadonlySet<string>;
  aiScope?: string | null;
  typeLabel?: (type: string) => string;
  groupLabel?: string;
  missingLabel?: string;
};

export type LayerFilterOptions = {
  query?: string;
  filter?: LayerFilter;
  collapsed?: ReadonlySet<string>;
};

export type LayerDropContext = {
  ids: Set<string>;
  hasBound: boolean;
  invalid: boolean;
  byId: Map<string, LayerRowMeta>;
};

export type LayerDropTarget = {
  valid: boolean;
  zone: DropZone;
  parentId: string | null;
  beforeId: string | null;
};

const EMPTY_IDS: ReadonlySet<string> = new Set<string>();

function plainText(source: string | undefined): string {
  return (source ?? "").replace(/<\/?(?:color|i|size)(?:\s*=\s*[^>]*)?>/gi, "");
}

function firstCharacter(source: string): string {
  return Array.from(source.trim())[0] ?? "";
}

function searchable(value: unknown): string {
  return value === null || value === undefined ? "" : String(value).trim().toLowerCase();
}

export function layerIndent(depth: number): number {
  const level = Math.max(0, Math.floor(depth));
  return level <= 5 ? level * 12 : Math.min(90, 60 + (level - 5) * 6);
}

export function layerGuideLeft(level: number): number {
  return 8 + layerIndent(level);
}

export function indexLayerRows(rows: readonly LayerRowMeta[]): Map<string, LayerRowMeta> {
  return new Map(rows.map(row => [row.id, row]));
}

export function buildLayerRows(scene: SceneDocument, options: LayerRowOptions = {}): LayerRowMeta[] {
  const roots = layersOf(scene);
  const index = layerIndex(roots);
  const elements = new Map(scene.elements.map(element => [element.id, element]));
  const bound = new Set<string>((scene.spine?.bindings ?? []).map(binding => binding.layerId));
  const changed = options.changedIds ?? EMPTY_IDS;
  const typeLabel = options.typeLabel ?? ((type: string) => type);
  const groupLabel = options.groupLabel ?? "group";
  const missingLabel = options.missingLabel ?? "layer";

  type Visit = { rows: LayerRowMeta[]; leaves: number; masks: number; bound: boolean };
  function nextSiblingMap(nodes: readonly LayerNode[]): Map<string, string | null> {
    return new Map(nodes.map((node, position) => [node.id, nodes[position + 1]?.id ?? null]));
  }
  function visit(nodes: readonly LayerNode[], depth: number, parentId: string | null, boundAncestor: boolean): Visit {
    const nextSiblings = nextSiblingMap(nodes);
    const rows: LayerRowMeta[] = [];
    let leaves = 0;
    let masks = 0;
    let subtreeBound = false;

    for (const node of [...nodes].reverse()) {
      const child = node.kind === "group"
        ? visit(node.children, depth + 1, node.id, boundAncestor || bound.has(node.id))
        : null;
      const element = node.kind === "element" ? elements.get(node.id) : undefined;
      const isGroup = node.kind === "group";
      const ownMask = element?.luaMask?.enabled ? 1 : 0;
      const maskCount = ownMask + (child?.masks ?? 0);
      const ownBound = bound.has(node.id);
      const name = isGroup
        ? node.name
        : element?.name || (element ? typeLabel(element.type) : missingLabel);
      const leafCount = isGroup ? child?.leaves ?? 0 : 1;
      const text = element?.type === "textbox" ? plainText(element.textBox?.text) : "";
      const terms = [
        name,
        isGroup ? `${groupLabel} group` : element ? `${element.type} ${typeLabel(element.type)}` : missingLabel,
        element?.color,
        element?.color?.replace(/#/g, ""),
        element?.imageAssetId,
        element?.prefabId,
        element?.luaMask?.imageId,
        text
      ].map(searchable);

      const row: LayerRowMeta = {
        id: node.id,
        depth,
        parentId,
        nextSiblingId: nextSiblings.get(node.id) ?? null,
        isGroup,
        name,
        count: isGroup ? leafCount : 0,
        ownVisible: node.visible,
        ownLocked: node.locked,
        visible: index.get(node.id)?.visible ?? node.visible,
        locked: index.get(node.id)?.locked ?? node.locked,
        animated: ownBound,
        masked: ownMask > 0,
        maskCount,
        changed: changed.has(node.id),
        aiScope: options.aiScope === node.id,
        subtreeBound: ownBound || (child?.bound ?? false),
        boundAncestor,
        search: terms.filter(Boolean).join(" "),
        textPreview: isGroup ? "" : firstCharacter(text),
        node,
        ...(element ? { element } : {})
      };
      rows.push(row, ...(child?.rows ?? []));
      leaves += leafCount;
      masks += maskCount;
      subtreeBound = subtreeBound || row.subtreeBound;
    }

    return { rows, leaves, masks, bound: subtreeBound };
  }

  return visit(roots, 0, null, false).rows;
}

function matches(row: LayerRowMeta, query: string, filter: LayerFilter): boolean {
  if (!query.split(/\s+/).filter(Boolean).every(term => row.search.includes(term))) return false;
  switch (filter) {
    case "group": return row.isGroup;
    case "locked": return row.locked;
    case "hidden": return !row.visible;
    case "animated": return row.animated;
    case "masked": return row.masked || (row.isGroup && row.maskCount > 0);
    case "changed": return row.changed;
    default: return true;
  }
}

function applyCollapsed(rows: readonly LayerRowMeta[], collapsed: ReadonlySet<string>): LayerRowMeta[] {
  const visible: LayerRowMeta[] = [];
  let hiddenBelowDepth: number | null = null;
  for (const row of rows) {
    if (hiddenBelowDepth !== null) {
      if (row.depth > hiddenBelowDepth) continue;
      hiddenBelowDepth = null;
    }
    visible.push(row);
    if (row.isGroup && collapsed.has(row.id)) hiddenBelowDepth = row.depth;
  }
  return visible;
}

export function filterLayerRows(rows: readonly LayerRowMeta[], options: LayerFilterOptions = {}): LayerRowMeta[] {
  const query = (options.query ?? "").trim().toLowerCase();
  const filter = options.filter ?? "all";
  const collapsed = options.collapsed ?? EMPTY_IDS;
  if (!query && filter === "all") return applyCollapsed(rows, collapsed);

  const hits = rows.filter(row => matches(row, query, filter));
  if (!hits.length) return [];
  const byId = indexLayerRows(rows);
  const visible = new Set<string>();
  for (const row of hits) {
    let id: string | null = row.id;
    while (id !== null && !visible.has(id)) {
      visible.add(id);
      id = byId.get(id)?.parentId ?? null;
    }
  }
  return applyCollapsed(rows.filter(row => visible.has(row.id)), collapsed);
}

export function collapsedAncestors(rows: readonly LayerRowMeta[], ids: Iterable<string>, collapsed: ReadonlySet<string>): string[] {
  const byId = indexLayerRows(rows);
  const expand = new Set<string>();
  for (const id of ids) {
    let parent = byId.get(id)?.parentId ?? null;
    while (parent !== null) {
      if (collapsed.has(parent)) expand.add(parent);
      parent = byId.get(parent)?.parentId ?? null;
    }
  }
  return [...expand];
}

/** Expanding removes ids from the persisted collapsed set. */
export function expandCollapsed(collapsed: ReadonlySet<string>, ids: Iterable<string>): Set<string> {
  const next = new Set(collapsed);
  for (const id of ids) next.delete(id);
  return next;
}

export function toggleCollapsed(collapsed: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(collapsed);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** Selection order can contain ids that the latest scene already removed. */
export function firstKnownSelection(rows: readonly LayerRowMeta[], selected: Iterable<string>): string | null {
  const byId = indexLayerRows(rows);
  for (const id of selected) if (byId.has(id)) return id;
  return null;
}

export function zoneForPointer(pointerY: number, top: number, height: number, isGroup: boolean): DropZone {
  const ratio = height > 0 ? (pointerY - top) / height : 0.5;
  if (isGroup && ratio >= 0.25 && ratio <= 0.75) return "inside";
  return ratio < 0.5 ? "above" : "below";
}

export function createLayerDropContext(rows: readonly LayerRowMeta[], ids: readonly string[]): LayerDropContext {
  const byId = indexLayerRows(rows);
  const known = ids.filter(id => byId.has(id));
  return {
    ids: new Set(known),
    hasBound: known.some(id => byId.get(id)?.subtreeBound),
    invalid: known.length === 0 || known.length !== ids.length,
    byId
  };
}

function invalidDrop(zone: DropZone): LayerDropTarget {
  return { valid: false, zone, parentId: null, beforeId: null };
}

/**
 * Predicts the result of moveLayers before any drop side effect. It rejects
 * self/descendant moves and the platform's forbidden nested bound groups.
 */
export function resolveLayerDrop(context: LayerDropContext, targetId: string, zone: DropZone): LayerDropTarget {
  if (context.invalid) return invalidDrop(zone);
  const target = context.byId.get(targetId);
  if (!target || (zone === "inside" && !target.isGroup) || context.ids.has(targetId)) return invalidDrop(zone);

  const parentId = zone === "inside" ? targetId : target.parentId;
  if (parentId !== null && !context.byId.has(parentId)) return invalidDrop(zone);
  let ancestor = parentId;
  while (ancestor !== null) {
    if (context.ids.has(ancestor)) return invalidDrop(zone);
    ancestor = context.byId.get(ancestor)?.parentId ?? null;
  }
  if (parentId !== null) {
    const parent = context.byId.get(parentId);
    if (parent && context.hasBound && (parent.animated || parent.boundAncestor)) return invalidDrop(zone);
  }
  return {
    valid: true,
    zone,
    parentId,
    beforeId: zone === "inside" ? null : zone === "above" ? target.nextSiblingId : targetId
  };
}

export function resolveRootDrop(context: LayerDropContext): LayerDropTarget {
  return context.invalid
    ? invalidDrop("inside")
    : { valid: true, zone: "inside", parentId: null, beforeId: null };
}
