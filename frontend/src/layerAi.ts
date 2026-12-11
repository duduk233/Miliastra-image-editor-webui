import type { SceneDocument, SceneElement } from './App';
import type { LayerNode } from './sceneLayers';
import { layerIndex, layersOf } from './sceneLayers';
import { sameValue as equal } from './sameValue';

type Args = Record<string, unknown>;
type Spine = NonNullable<SceneDocument['spine']>;

export type SceneChange = { changedIds: Set<string>; removed: number };
export type ScopeProblem = { code: 'SCOPE_CONFLICT' | 'OUT_OF_SCOPE'; error: string };

/** An empty or missing aiScope means the whole scene is editable. */
export function scopeOf(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

// zIndex is derived from the layer tree. Inserting a node reindexes every element,
// which is bookkeeping rather than an edit to those layers.
const withoutZ = (element: SceneElement) => ({ ...element, zIndex: 0 });

const nodeState = (node: LayerNode) => {
  if (node.kind !== 'group') return node;
  const { children, ...state } = node;
  return state;
};

function childIds(layers: LayerNode[]): Map<string | null, string[]> {
  const result = new Map<string | null, string[]>([[null, layers.map(node => node.id)]]);
  const visit = (nodes: LayerNode[]) => {
    for (const node of nodes) {
      if (node.kind !== 'group') continue;
      result.set(node.id, node.children.map(child => child.id));
      visit(node.children);
    }
  };
  visit(layers);
  return result;
}

// Compare surviving siblings only, so inserting a node does not mark the whole parent.
function markReordered(changed: Set<string>, before: string[], after: string[]) {
  const afterIds = new Set(after), beforeIds = new Set(before);
  const keptBefore = before.filter(id => afterIds.has(id));
  const keptAfter = after.filter(id => beforeIds.has(id));
  if (keptBefore.length === keptAfter.length && keptBefore.every((id, index) => id === keptAfter[index])) return;
  keptBefore.forEach((id, index) => { if (keptAfter[index] !== id) changed.add(id); });
}

function addAnimationChanges(changed: Set<string>, before: Spine | null, after: Spine | null) {
  const beforeIds = new Set(before?.bindings.map(binding => binding.layerId) ?? []);
  const afterIds = new Set(after?.bindings.map(binding => binding.layerId) ?? []);
  for (const id of afterIds) if (!beforeIds.has(id)) changed.add(id);
  for (const id of beforeIds) if (!afterIds.has(id)) changed.add(id);
  if (!before || !after) {
    if (before || after) for (const id of new Set([...beforeIds, ...afterIds])) changed.add(id);
    return;
  }
  const rebound = new Map(before.bindings.map(binding => [binding.layerId, binding]));
  for (const binding of after.bindings) {
    const old = rebound.get(binding.layerId);
    if (old && !equal(old, binding)) changed.add(binding.layerId);
  }
  if (!equal(before.skeleton, after.skeleton) || before.animation !== after.animation ||
      !equal(before.origin, after.origin) || before.scale !== after.scale || before.loop !== after.loop) {
    for (const id of new Set([...beforeIds, ...afterIds])) changed.add(id);
  }
}

/** IDs touched by an AI edit. Removed IDs are included; removed counts deleted nodes. */
export function diffScene(before: SceneDocument, after: SceneDocument): SceneChange {
  const changedIds = new Set<string>();
  const beforeElements = new Map(before.elements.map(element => [element.id, element]));
  const afterElements = new Map(after.elements.map(element => [element.id, element]));
  for (const [id, element] of afterElements) {
    const old = beforeElements.get(id);
    if (!old) changedIds.add(id);
    else if (!equal(withoutZ(old), withoutZ(element))) changedIds.add(id);
  }
  const beforeLayers = layersOf(before), afterLayers = layersOf(after);
  const beforeIndex = layerIndex(beforeLayers), afterIndex = layerIndex(afterLayers);
  for (const [id, entry] of afterIndex) {
    const old = beforeIndex.get(id);
    if (!old) changedIds.add(id);
    else if (old.parentId !== entry.parentId || !equal(nodeState(old.node), nodeState(entry.node))) changedIds.add(id);
  }
  const beforeChildren = childIds(beforeLayers), afterChildren = childIds(afterLayers);
  for (const [parent, ids] of afterChildren) {
    const previous = beforeChildren.get(parent);
    if (previous) markReordered(changedIds, previous, ids);
  }
  const beforeKeys = new Set([...beforeElements.keys(), ...beforeIndex.keys()]);
  const afterKeys = new Set([...afterElements.keys(), ...afterIndex.keys()]);
  let removed = 0;
  for (const id of beforeKeys) {
    if (afterKeys.has(id)) continue;
    changedIds.add(id);
    removed++;
  }
  addAnimationChanges(changedIds, before.spine ?? null, after.spine ?? null);
  return { changedIds, removed };
}

function descendants(node: LayerNode): Set<string> {
  const result = new Set<string>();
  const visit = (nodes: LayerNode[]) => {
    for (const node of nodes) {
      result.add(node.id);
      if (node.kind === 'group') visit(node.children);
    }
  };
  if (node.kind === 'group') visit(node.children);
  return result;
}

function insideFactory(index: Map<string, { parentId: string | null }>, scope: string) {
  return (value: unknown): boolean => {
    if (typeof value !== 'string') return false;
    let parent = index.get(value)?.parentId;
    while (parent !== null && parent !== undefined) {
      if (parent === scope) return true;
      parent = index.get(parent)?.parentId;
    }
    return false;
  };
}

const forbiddenInScope = new Set(['clear_canvas', 'set_elements', 'set_canvas', 'import_source',
  'set_spine_animation', 'edit_spine_keys', 'undo', 'redo']);

/**
 * Reject commands before they touch the draft. Only the scoped group's subtree may
 * change; the group itself may only be renamed. Reads and set_selection always pass.
 */
export function scopeOperationProblem(scope: string, name: string, args: Args, scene: SceneDocument): ScopeProblem | null {
  const index = layerIndex(layersOf(scene));
  const scopeEntry = index.get(scope);
  if (!scopeEntry || scopeEntry.node.kind !== 'group') {
    return { code: 'SCOPE_CONFLICT', error: `AI scope group no longer exists: ${scope}` };
  }
  const inside = insideFactory(index, scope);
  const out = (error: string): ScopeProblem => ({ code: 'OUT_OF_SCOPE', error: `Outside AI scope "${scope}": ${error}` });
  const ids = (value: unknown): string[] => Array.isArray(value)
    ? value.filter((id): id is string => typeof id === 'string') : [];
  if (forbiddenInScope.has(name)) return out(`${name} is not available while an AI group scope is active`);

  switch (name) {
    case 'add_element':
    case 'add_elements':
      if (typeof args.parentId !== 'string') return out('add requests must pass an explicit parentId inside the scoped group');
      if (args.parentId !== scope && !inside(args.parentId)) return out(`parentId ${args.parentId} is not inside the scoped group`);
      if (args.beforeId !== undefined && args.beforeId !== null && !inside(args.beforeId)) {
        return out(`beforeId ${String(args.beforeId)} is not inside the scoped group`);
      }
      return null;
    case 'update_element':
    case 'remove_element':
      return inside(args.id) ? null : out(`${String(args.id)} is not inside the scoped group`);
    case 'update_elements': {
      for (const row of Array.isArray(args.updates) ? args.updates : []) {
        if (!inside((row as Args | null)?.id)) return out(`${String((row as Args | null)?.id)} is not inside the scoped group`);
      }
      return null;
    }
    case 'remove_elements':
    case 'remove_layers':
    case 'ungroup_layers':
    case 'translate_layers':
    case 'duplicate_layers':
      for (const id of ids(args.ids)) if (!inside(id)) return out(`${id} is not inside the scoped group`);
      return null;
    case 'group_layers':
      if (args.id === scope) return out('the scoped group cannot be recreated by grouping');
      for (const id of ids(args.ids)) if (!inside(id)) return out(`${id} is not inside the scoped group`);
      return null;
    case 'update_layer':
      if (args.id === scope) {
        const keys = Object.keys(args).filter(key => key !== 'id' && key !== 'baseRevision');
        if (keys.some(key => key !== 'name')) return out('only renaming is allowed on the scoped group itself');
        return null;
      }
      return inside(args.id) ? null : out(`${String(args.id)} is not inside the scoped group`);
    case 'move_layers': {
      for (const id of ids(args.ids)) if (!inside(id)) return out(`${id} is not inside the scoped group`);
      const parent = args.parentId;
      if (parent !== scope && !inside(parent)) return out(`parentId ${String(parent)} is not inside the scoped group`);
      if (args.beforeId !== undefined && args.beforeId !== null && !inside(args.beforeId)) {
        return out(`beforeId ${String(args.beforeId)} is not inside the scoped group`);
      }
      return null;
    }
    default:
      return null;
  }
}

/**
 * Compare the published candidate with the live scene. Everything outside the
 * scoped subtree must stay byte-identical apart from derived zIndex values.
 */
export function scopedChangeProblem(before: SceneDocument, after: SceneDocument, scope: string): ScopeProblem | null {
  const out = (code: ScopeProblem['code'], error: string): ScopeProblem => ({ code, error });
  let beforeIndex, afterIndex;
  try {
    beforeIndex = layerIndex(layersOf(before));
    afterIndex = layerIndex(layersOf(after));
  } catch (error) {
    return out('SCOPE_CONFLICT', error instanceof Error ? error.message : String(error));
  }
  const beforeEntry = beforeIndex.get(scope), afterEntry = afterIndex.get(scope);
  if (!beforeEntry || beforeEntry.node.kind !== 'group') {
    return out('SCOPE_CONFLICT', `AI scope group no longer exists: ${scope}`);
  }
  if (!afterEntry || afterEntry.node.kind !== 'group') {
    return out('OUT_OF_SCOPE', `The AI scope group cannot be removed or ungrouped: ${scope}`);
  }
  if (afterEntry.parentId !== beforeEntry.parentId) {
    return out('OUT_OF_SCOPE', `The AI scope group cannot be moved: ${scope}`);
  }
  const oldNode = beforeEntry.node, newNode = afterEntry.node;
  if (oldNode.kind !== 'group' || newNode.kind !== 'group') return out('SCOPE_CONFLICT', 'Scope node is not a group');
  if (oldNode.visible !== newNode.visible || oldNode.locked !== newNode.locked) {
    return out('OUT_OF_SCOPE', `The AI scope group cannot be hidden, shown or locked: ${scope}`);
  }
  const beforeInside = descendants(oldNode), afterInside = descendants(newNode);
  for (const id of afterInside) {
    if (beforeIndex.has(id) && !beforeInside.has(id)) return out('OUT_OF_SCOPE', `Layer ${id} was moved into the AI scope`);
  }
  for (const id of beforeInside) {
    if (afterIndex.has(id) && !afterInside.has(id)) return out('OUT_OF_SCOPE', `Layer ${id} left the AI scope`);
  }
  for (const key of ['canvas', 'meta', 'library'] as const) {
    if (!equal(before[key], after[key])) return out('OUT_OF_SCOPE', `Changing scene.${key} is not allowed while a scope is active`);
  }
  const beforeSpine = before.spine ?? null, afterSpine = after.spine ?? null;
  if (beforeSpine && !afterSpine) {
    // Dropping the last in-scope binding also drops the now-unused skeleton document.
    if (beforeSpine.bindings.some(binding => !beforeInside.has(binding.layerId))) {
      return out('OUT_OF_SCOPE', 'The global animation used by layers outside the AI scope cannot be removed');
    }
  } else if (!beforeSpine && afterSpine) {
    return out('OUT_OF_SCOPE', 'Adding a global animation is not allowed while a scope is active');
  }
  if (beforeSpine && afterSpine) {
    const { bindings: beforeBindings, ...beforeRest } = beforeSpine;
    const { bindings: afterBindings, ...afterRest } = afterSpine;
    if (!equal(beforeRest, afterRest)) {
      return out('OUT_OF_SCOPE', 'Skeleton and animation settings cannot change while a scope is active');
    }
    const rebound = new Map(beforeBindings.map(binding => [binding.layerId, binding]));
    for (const binding of afterBindings) {
      const old = rebound.get(binding.layerId);
      if (!old && !afterInside.has(binding.layerId)) {
        return out('OUT_OF_SCOPE', `Animation binding ${binding.layerId} was added outside the AI scope`);
      }
      if (old && !equal(old, binding) && !afterInside.has(binding.layerId)) {
        return out('OUT_OF_SCOPE', `Animation binding ${binding.layerId} changed outside the AI scope`);
      }
    }
    for (const id of rebound.keys()) {
      if (!afterBindings.some(binding => binding.layerId === id) && !beforeInside.has(id)) {
        return out('OUT_OF_SCOPE', `Animation binding ${id} was removed outside the AI scope`);
      }
    }
  }
  const beforeChildren = childIds(layersOf(before)), afterChildren = childIds(layersOf(after));
  for (const [id, entry] of afterIndex) {
    if (id === scope || afterInside.has(id)) continue;
    const old = beforeIndex.get(id);
    if (!old) return out('OUT_OF_SCOPE', `New layer ${id} was added outside the AI scope`);
    if (old.parentId !== entry.parentId) return out('OUT_OF_SCOPE', `Layer ${id} was moved outside the AI scope`);
    if (!equal(nodeState(old.node), nodeState(entry.node))) return out('OUT_OF_SCOPE', `Layer ${id} changed outside the AI scope`);
    if (!equal(beforeChildren.get(id) ?? [], afterChildren.get(id) ?? [])) {
      return out('OUT_OF_SCOPE', `Children of ${id} changed outside the AI scope`);
    }
  }
  if (!equal(beforeChildren.get(null) ?? [], afterChildren.get(null) ?? [])) {
    return out('OUT_OF_SCOPE', 'Root layer order changed outside the AI scope');
  }
  const beforeElements = new Map(before.elements.map(element => [element.id, element]));
  const afterElements = new Map(after.elements.map(element => [element.id, element]));
  for (const [id, element] of afterElements) {
    if (afterInside.has(id)) continue;
    const old = beforeElements.get(id);
    if (!old) return out('OUT_OF_SCOPE', `New element ${id} was added outside the AI scope`);
    if (!equal(withoutZ(old), withoutZ(element))) return out('OUT_OF_SCOPE', `Element ${id} changed outside the AI scope`);
  }
  for (const id of beforeElements.keys()) {
    if (!afterElements.has(id) && !beforeInside.has(id)) return out('OUT_OF_SCOPE', `Element ${id} was removed outside the AI scope`);
  }
  return null;
}

/** Groups that would lose their own Spine binding if ungrouped. */
export function boundGroupIds(scene: SceneDocument, ids: readonly string[]): string[] {
  const index = layerIndex(layersOf(scene));
  const bound = new Set(scene.spine?.bindings.map(binding => binding.layerId) ?? []);
  return ids.filter(id => index.get(id)?.node.kind === 'group' && bound.has(id));
}
