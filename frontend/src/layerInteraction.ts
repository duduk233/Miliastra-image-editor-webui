import type { SceneDocument, SceneElement } from './App';
import { intersectsSelection } from './editorSelection';
import { layerIndex, layersOf, rootSelection, type LayerEntry, type LayerNode } from './sceneLayers';

export type LayerFlag = 'visible' | 'locked';

/** Use local flags: restoring a parent must preserve the child overrides. */
export function layerSelection(scene: SceneDocument, ids: readonly string[]) {
  const layers = layersOf(scene), index = layerIndex(layers);
  const roots = rootSelection(layers, ids.filter(id => index.has(id)));
  const entries = roots.map(id => index.get(id)!);
  const parent = entries[0]?.parentId ?? null;
  const group = parent ? index.get(parent)?.node : null;
  const siblings = group?.kind === 'group' ? group.children : layers;
  const start = siblings.findIndex(n => n.id === roots[0]);
  const canGroup = roots.length > 0 && roots.every((id,i) => siblings[start+i]?.id === id);
  const canUngroup = roots.length > 0 && entries.every(e => e.node.kind === 'group');
  const bound = new Set(scene.spine?.bindings.map(b => b.layerId));
  const animated = entries.flatMap(({node}) => node.kind === 'group' && bound.has(node.id) ? [node.name] : []);
  const sharedParent = entries.every(e => e.parentId === parent) ? parent : null;
  return {roots, canGroup, canUngroup, animated, sharedParent,
    visible: entries.every(e => e.node.visible), locked: entries.every(e => e.node.locked)};
}

export function toggleLayerFlag(scene: SceneDocument, ids: readonly string[], flag: LayerFlag) {
  const selection = layerSelection(scene,ids);
  if (!selection.roots.length) return scene;
  const targets = new Set(selection.roots), value = !selection[flag];
  function visit(nodes: LayerNode[]): LayerNode[] {
    return nodes.map(node => {
      if (targets.has(node.id)) return {...node, [flag]:value};
      return node.kind === 'group' ? {...node, children:visit(node.children)} : node;
    });
  }
  return {...scene, layers:visit(layersOf(scene))};
}

export function layerInScope(index: Map<string,LayerEntry>, id: string, scope: string | null) {
  if (!scope) return true;
  for (let cursor: string | null = id; cursor; cursor = index.get(cursor)?.parentId ?? null) {
    if (cursor === scope) return true;
  }
  return false;
}

/** Same rotated hit boxes as marquee selection, front to back, even under a group overlay. */
export function layersAtPoint(ordered: SceneElement[], index: Map<string,LayerEntry>, scope: string | null,
  point: {x:number; y:number}) {
  const rect = {...point, width:0, height:0};
  return ordered.filter(element => {
    const entry = index.get(element.id);
    return entry?.visible && !entry.locked && layerInScope(index,element.id,scope) && intersectsSelection(element,rect);
  }).reverse();
}

export function nextHit(hits: SceneElement[], selectedId: string | null) {
  if (!hits.length) return null;
  return hits[(hits.findIndex(e => e.id === selectedId) + 1) % hits.length].id;
}
