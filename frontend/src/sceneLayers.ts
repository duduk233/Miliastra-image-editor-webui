import type { SceneDocument, SceneElement } from "./App";

/** Children and roots are stored back-to-front. Geometry remains in canvas coordinates. */
export type LayerNode = { id: string; visible: boolean; locked: boolean } & (
  | { kind: "element" }
  | { kind: "group"; name: string; children: LayerNode[] }
);
export type SceneFragment = { elements: SceneElement[]; layers: LayerNode[]; spine?: SceneDocument['spine'] };
export type LayerEntry = { node: LayerNode; parentId: string | null; visible: boolean; locked: boolean };
export type LayerInsertion = { parentId: string | null; beforeId?: string | null };
export type LayerCommand =
  | { kind: "group"; ids: string[]; id?: string; name?: string }
  | { kind: "ungroup" | "remove"; ids: string[] }
  | { kind: "patch"; id: string; patch: { name?: string; visible?: boolean; locked?: boolean } }
  | { kind: "move"; ids: string[]; parentId: string | null; beforeId: string | null }
  | { kind: "translate" | "duplicate"; ids: string[]; dx: number; dy: number };
export const MAX_LAYER_DEPTH = 32;
export const elementLayer = (id: string): LayerNode => ({ id, kind: "element", visible: true, locked: false });

export function layersOf(scene: Pick<SceneDocument, "elements" | "layers">): LayerNode[] {
  return scene.layers ?? [...scene.elements].sort((a, b) => a.zIndex - b.zIndex).map(e => elementLayer(e.id));
}

export function layerIndex(layers: LayerNode[]): Map<string, LayerEntry> {
  const result = new Map<string, LayerEntry>();
  function visit(nodes: LayerNode[], parentId: string | null, visible: boolean, locked: boolean, depth: number) {
    if (depth > MAX_LAYER_DEPTH) throw new Error("图层嵌套过深 / Layer nesting is too deep");
    for (const node of nodes) {
      if (result.has(node.id)) throw new Error(`Duplicate layer id: ${node.id}`);
      const entry = { node, parentId, visible: visible && node.visible, locked: locked || node.locked };
      result.set(node.id, entry);
      if (node.kind === "group") visit(node.children, node.id, entry.visible, entry.locked, depth + 1);
    }
  }
  visit(layers, null, true, false, 0);
  return result;
}

export function childrenOf(layers: LayerNode[], parentId: string | null): LayerNode[] {
  if (parentId === null) return layers;
  const node = layerIndex(layers).get(parentId)?.node;
  if (!node || node.kind !== "group") throw new Error(`Group not found: ${parentId}`);
  return node.children;
}

export function flattenLayers(layers: LayerNode[]): string[] {
  return layers.flatMap(node => node.kind === "group" ? flattenLayers(node.children) : [node.id]);
}

/** Reconcile legacy element-only edits, then derive the sole global drawing order. */
export function normalizeSceneLayers(scene: SceneDocument): SceneDocument {
  const elements = new Map(scene.elements.map(e => [e.id, e]));
  if (elements.size !== scene.elements.length) throw new Error("Duplicate element id");
  const seen = new Set<string>();
  const bound = new Set(scene.spine?.bindings.map(binding=>binding.layerId));
  function reconcile(nodes: LayerNode[], depth = 0, motionParent = false): LayerNode[] {
    if (depth > MAX_LAYER_DEPTH) throw new Error("Layer nesting is too deep");
    return nodes.flatMap<LayerNode>(node => {
      if (seen.has(node.id)) throw new Error(`Duplicate layer id: ${node.id}`);
      seen.add(node.id);
      if (node.kind === "group") {
        if (elements.has(node.id)) throw new Error(`Group/element id collision: ${node.id}`);
        const animated = bound.has(node.id);
        if (motionParent && animated) throw new Error(`动画组不可嵌套 / Nested bound groups would transform twice: ${node.id}`);
        return [{ ...node, children: reconcile(node.children, depth + 1, motionParent || animated) }];
      }
      return elements.has(node.id) ? [node] : [];
    });
  }
  const layers = reconcile(layersOf(scene));
  const bindings = scene.spine?.bindings.filter(b=>seen.has(b.layerId));
  const pruned = scene.spine && bindings && bindings.length!==scene.spine.bindings.length
    ? {spine:bindings.length ? {...scene.spine,bindings} : null} : {};
  for (const e of [...scene.elements].sort((a, b) => a.zIndex - b.zIndex)) {
    if (!seen.has(e.id)) layers.push(elementLayer(e.id));
  }
  return { ...scene, ...pruned, layers, elements: flattenLayers(layers).map((id, zIndex) => {
    const e = elements.get(id)!;
    return e.zIndex === zIndex ? e : { ...e, zIndex };
  }) };
}

export function rootSelection(layers: LayerNode[], ids: readonly string[]): string[] {
  const index = layerIndex(layers), chosen = new Set(ids);
  for (const id of chosen) if (!index.has(id)) throw new Error(`Layer not found: ${id}`);
  return [...index.keys()].filter(id => {
    if (!chosen.has(id)) return false;
    let parent = index.get(id)!.parentId;
    while (parent !== null) {
      if (chosen.has(parent)) return false;
      parent = index.get(parent)!.parentId;
    }
    return true;
  });
}

export function selectedLeafIds(scene: SceneDocument, ids: readonly string[]): string[] {
  const layers = layersOf(scene), index = layerIndex(layers);
  return rootSelection(layers, ids).flatMap(id => {
    const node = index.get(id)!.node;
    return node.kind === "group" ? flattenLayers(node.children) : [id];
  });
}

export function visibleElements(scene: SceneDocument): SceneElement[] {
  const index = layerIndex(layersOf(scene));
  return scene.elements.filter(e => index.get(e.id)?.visible);
}

function editChildren(layers: LayerNode[], parentId: string | null, edit: (nodes: LayerNode[]) => LayerNode[]): LayerNode[] {
  if (parentId === null) return edit(layers);
  return layers.map(node => node.kind !== "group" ? node : {
    ...node, children: node.id === parentId ? edit(node.children) : editChildren(node.children, parentId, edit)
  });
}

export function patchLayer(scene: SceneDocument, id: string, patch: { name?: string; visible?: boolean; locked?: boolean }): SceneDocument {
  const layers = layersOf(scene), entry = layerIndex(layers).get(id);
  if (!entry) throw new Error(`Layer not found: ${id}`);
  const { name, ...state } = patch;
  return normalizeSceneLayers({ ...scene,
    elements: entry.node.kind === "element" && name !== undefined
      ? scene.elements.map(e => e.id === id ? { ...e, name } : e) : scene.elements,
    layers: editChildren(layers, entry.parentId, nodes => nodes.map(node => node.id !== id ? node : {
      ...node, ...state, ...(node.kind === "group" && name !== undefined ? { name } : {})
    }))
  });
}

export function groupLayers(scene: SceneDocument, ids: readonly string[], id: string, name: string): SceneDocument {
  const layers = layersOf(scene), index = layerIndex(layers), roots = rootSelection(layers, ids);
  if (!roots.length) throw new Error("请先选择图元 / Select layers first");
  if (index.has(id)) throw new Error(`Duplicate layer id: ${id}`);
  const parent = index.get(roots[0])!.parentId, siblings = childrenOf(layers, parent);
  const selected = new Set(roots), positions = siblings.flatMap((node, i) => selected.has(node.id) ? [i] : []);
  if (roots.some(value => index.get(value)!.parentId !== parent) || positions[positions.length - 1] - positions[0] + 1 !== roots.length) {
    throw new Error("请先调整层级：仅同级连续图层可以编组 / Arrange layers first: group consecutive siblings only");
  }
  const group: LayerNode = { id, kind: "group", name, visible: true, locked: false, children: siblings.filter(n => selected.has(n.id)) };
  return normalizeSceneLayers({ ...scene, layers: editChildren(layers, parent, nodes => [
    ...nodes.slice(0, positions[0]), group, ...nodes.slice(positions[positions.length - 1] + 1)
  ]) });
}

export function ungroupLayers(scene: SceneDocument, ids: readonly string[]): SceneDocument {
  let layers = layersOf(scene);
  for (const id of rootSelection(layers, ids)) {
    const entry = layerIndex(layers).get(id)!;
    if (entry.node.kind !== "group") throw new Error(`Not a group: ${id}`);
    const group = entry.node;
    layers = editChildren(layers, entry.parentId, nodes => nodes.flatMap(node => node.id !== id ? [node] :
      group.children.map(child => ({ ...child, visible: child.visible && group.visible, locked: child.locked || group.locked }))));
  }
  return normalizeSceneLayers({ ...scene, layers });
}

export function removeLayers(scene: SceneDocument, ids: readonly string[]): SceneDocument {
  const layers = layersOf(scene), chosen = new Set(rootSelection(layers, ids));
  const leaves = new Set(selectedLeafIds(scene, [...chosen]));
  const prune = (nodes: LayerNode[]): LayerNode[] => nodes.filter(n => !chosen.has(n.id)).map(n =>
    n.kind === "group" ? { ...n, children: prune(n.children) } : n);
  return normalizeSceneLayers({ ...scene, layers: prune(layers), elements: scene.elements.filter(e => !leaves.has(e.id)) });
}

export function moveLayers(scene: SceneDocument, ids: readonly string[], parentId: string | null, beforeId: string | null = null): SceneDocument {
  const layers = layersOf(scene), index = layerIndex(layers), roots = rootSelection(layers, ids), chosen = new Set(roots);
  childrenOf(layers, parentId);
  let parent = parentId;
  while (parent !== null) {
    if (chosen.has(parent)) throw new Error("不能移入自身或后代 / Cannot move a group into itself or its descendants");
    parent = index.get(parent)!.parentId;
  }
  if (beforeId !== null && index.get(beforeId)?.parentId !== parentId) throw new Error("Insertion target is not a sibling");
  if (beforeId !== null && chosen.has(beforeId)) return scene;
  const prune = (nodes: LayerNode[]): LayerNode[] => nodes.filter(n => !chosen.has(n.id)).map(n =>
    n.kind === "group" ? { ...n, children: prune(n.children) } : n);
  const moved = roots.map(id => index.get(id)!.node);
  return normalizeSceneLayers({ ...scene, layers: editChildren(prune(layers), parentId, nodes => {
    const at = beforeId === null ? nodes.length : nodes.findIndex(n => n.id === beforeId);
    return [...nodes.slice(0, at), ...moved, ...nodes.slice(at)];
  }) });
}

export function reorderLayers(scene: SceneDocument, ids: readonly string[], direction: "up" | "down" | "top" | "bottom"): SceneDocument {
  const layers = layersOf(scene), chosen = new Set(rootSelection(layers, ids));
  const reorder = (nodes: LayerNode[]): LayerNode[] => {
    let list = nodes.map(n => n.kind === "group" ? { ...n, children: reorder(n.children) } : n);
    if (direction === "top" || direction === "bottom") {
      const a = list.filter(n => chosen.has(n.id)), b = list.filter(n => !chosen.has(n.id));
      list = direction === "top" ? [...b, ...a] : [...a, ...b];
    } else if (direction === "up") {
      for (let i = list.length - 2; i >= 0; i--) if (chosen.has(list[i].id) && !chosen.has(list[i + 1].id)) [list[i], list[i + 1]] = [list[i + 1], list[i]];
    } else {
      for (let i = 1; i < list.length; i++) if (chosen.has(list[i].id) && !chosen.has(list[i - 1].id)) [list[i], list[i - 1]] = [list[i - 1], list[i]];
    }
    return list;
  };
  return normalizeSceneLayers({ ...scene, layers: reorder(layers) });
}

export function copyLayers(scene: SceneDocument, ids: readonly string[]): SceneFragment {
  const layers = layersOf(scene), index = layerIndex(layers), roots = rootSelection(layers, ids);
  const leaves = new Set(selectedLeafIds(scene, roots));
  const selected = roots.map(id => index.get(id)!.node);
  const included = layerIndex(selected);
  const bindings = scene.spine?.bindings.filter(b=>included.has(b.layerId));
  const spine = scene.spine && bindings?.length ? {...scene.spine, origin:scene.spine.origin ?? [scene.canvas.width/2,scene.canvas.height/2] as [number,number], bindings} : undefined;
  return structuredClone({ elements: scene.elements.filter(e => leaves.has(e.id)), layers:selected, ...(spine ? {spine} : {}) });
}

export function cloneLayers(fragment: SceneFragment, makeId: () => string, dx = 0, dy = dx): SceneFragment {
  const ids = new Map([...layerIndex(fragment.layers).keys()].map(id => [id, makeId()]));
  const clone = (nodes: LayerNode[]): LayerNode[] => nodes.map(n => n.kind === "group"
    ? { ...n, id: ids.get(n.id)!, children: clone(n.children) } : { ...n, id: ids.get(n.id)! });
  const spine = fragment.spine ? {...fragment.spine, bindings:fragment.spine.bindings.map(b=>({...b,layerId:ids.get(b.layerId)!,offset:[(b.offset?.[0]??0)+dx,(b.offset?.[1]??0)+dy] as [number,number]}))} : undefined;
  return { elements: structuredClone(fragment.elements).map(e => ({ ...e, id: ids.get(e.id)!, x: e.x + dx, y: e.y + dy })), layers: clone(fragment.layers), ...(spine ? {spine} : {}) };
}

export function insertionTarget(scene: SceneDocument, selection: readonly string[], scope: string | null): { parentId: string | null; beforeId: string | null } {
  const layers = layersOf(scene), index = layerIndex(layers), roots = rootSelection(layers, selection.filter(id => index.has(id)));
  // Consecutive tool calls can remove the entered group before React clears the view state.
  const currentScope = scope !== null && index.get(scope)?.node.kind === "group" ? scope : null;
  const parentId = roots.length && roots.every(id => index.get(id)!.parentId === index.get(roots[0])!.parentId)
    ? index.get(roots[0])!.parentId : currentScope;
  const siblings = childrenOf(layers, parentId);
  const positions = siblings.flatMap((n, i) => roots.includes(n.id) ? [i] : []);
  return { parentId, beforeId: positions.length ? siblings[Math.max(...positions) + 1]?.id ?? null : null };
}

export function insertLayers(scene: SceneDocument, fragment: SceneFragment, parentId: string | null, beforeId: string | null = null): SceneDocument {
  const layers = layersOf(scene), index = layerIndex(layers);
  childrenOf(layers, parentId);
  for (const id of layerIndex(fragment.layers).keys()) if (index.has(id)) throw new Error(`Duplicate layer id: ${id}`);
  if (beforeId !== null && index.get(beforeId)?.parentId !== parentId) throw new Error("Insertion target is not a sibling");
  let spine = scene.spine;
  if (fragment.spine) {
    if (!spine) spine=fragment.spine;
    else {
      if (JSON.stringify(spine.skeleton)!==JSON.stringify(fragment.spine.skeleton) || spine.animation!==fragment.spine.animation) throw new Error('组与画布使用不同的 Spine 动作 / This group uses a different Spine animation');
      const [sx,sy]=spine.origin??[scene.canvas.width/2,scene.canvas.height/2];
      const [fx,fy]=fragment.spine.origin??[sx,sy];
      spine={...spine,bindings:[...spine.bindings,...fragment.spine.bindings.map(b=>({...b,offset:[(b.offset?.[0]??0)+fx-sx,(b.offset?.[1]??0)+fy-sy] as [number,number]}))]};
    }
  }
  return normalizeSceneLayers({ ...scene, ...(spine ? {spine} : {}), elements: [...scene.elements, ...fragment.elements],
    layers: editChildren(layers, parentId, nodes => {
      const at = beforeId === null ? nodes.length : nodes.findIndex(n => n.id === beforeId);
      return [...nodes.slice(0, at), ...fragment.layers, ...nodes.slice(at)];
    }) });
}

/** The user's selection policy: only intercept at levels with >= 2 groups. */
export function canvasSelectionTarget(scene: SceneDocument, elementId: string, scope: string | null,
  context?: { layers: LayerNode[]; index: Map<string, LayerEntry> }): string | null {
  const layers = context?.layers ?? layersOf(scene), index = context?.index ?? layerIndex(layers), entry = index.get(elementId);
  if (!entry?.visible) return null;
  const path: string[] = [elementId];
  let parent = entry.parentId;
  while (parent !== scope && parent !== null) { path.unshift(parent); parent = index.get(parent)!.parentId; }
  if (parent !== scope) return null;
  const scoped = scope ? index.get(scope)?.node : null;
  let siblings = scoped?.kind === "group" ? scoped.children : layers;
  for (const id of path) {
    const node = index.get(id)!.node;
    if (node.kind === "element" || siblings.filter(n => n.kind === "group").length >= 2) return index.get(id)!.locked ? null : id;
    siblings = node.children;
  }
  return elementId;
}

/** zIndex edits must leave each subtree contiguous; reparenting is always explicit. */
export function sortLayersByElements(scene: SceneDocument): SceneDocument {
  const desired = [...scene.elements].sort((a, b) => a.zIndex - b.zIndex).map(e => e.id);
  const rank = new Map(desired.map((id, i) => [id, i]));
  const position = (node: LayerNode): number => node.kind === "element" ? rank.get(node.id)! : Math.min(Infinity, ...node.children.map(position));
  const sort = (nodes: LayerNode[]): LayerNode[] => nodes.map(n => n.kind === "group" ? { ...n, children: sort(n.children) } : n)
    .sort((a, b) => position(a) - position(b));
  const layers = sort(layersOf(scene));
  if (JSON.stringify(flattenLayers(layers)) !== JSON.stringify(desired)) throw new Error("Use move_layers to move across groups; zIndex cannot split a group");
  return normalizeSceneLayers({ ...scene, layers });
}
