import type { CanvasMask, SceneDocument, SceneElement, ShapeType } from './App';
import type { EditorBridge, ElementPatch, ElementUpdate } from './webmcp';
import { translateSelection } from './editorSelection';
import { cloneLayers, copyLayers, elementLayer, groupLayers, insertionTarget, insertLayers, layerIndex,
  layersOf, moveLayers, normalizeSceneLayers, patchLayer, removeLayers, selectedLeafIds,
  sortLayersByElements, ungroupLayers } from './sceneLayers';
import { replaceSpineKeys } from './spineMotion';
import { sameValue } from './sameValue';

export type Draft = {
  scene: SceneDocument;
  selection?: string[];
  background?: string;
  resetScope?: boolean;
  imported?: string[];
  cleared?: boolean;
  previewMotion?: boolean;
};

interface Defaults {
  selection: string[];
  scope: string | null;
  groupName: string;
  create(type: ShapeType, input: ElementPatch, current: SceneDocument): SceneElement;
  update(updates: ElementUpdate[], current: SceneDocument, write: (scene: SceneDocument) => void): {ok:boolean; count?:number; error?:string};
  mask(canvas: SceneDocument['canvas']): CanvasMask;
  empty(): SceneDocument;
  load: (type: Parameters<EditorBridge['importSource']>[0], content: string, name: string) => Promise<{scene:SceneDocument; warnings:string[]}>;
}

type DraftCommands = Pick<EditorBridge, 'getScene' | 'setSpine' | 'editSpine' | 'addElements' | 'editLayers' |
  'updateElements' | 'removeElements' | 'setCanvas' | 'clearCanvas' | 'importSource' | 'setSelection'>;

/** Each invocation owns an immutable scene branch. Only the host may publish it or change the UI. */
export function createSceneDraft(initial: SceneDocument, defaults: Defaults): DraftCommands & { draft: Draft } {
  const draft: Draft = {scene: initial};
  const selection = () => draft.selection ?? defaults.selection;
  const scope = () => draft.resetScope ? null : defaults.scope;
  function write(scene: SceneDocument) {
    draft.scene = scene;
    if (draft.selection) {
      const index = layerIndex(layersOf(scene));
      draft.selection = draft.selection.filter(id => index.has(id));
    }
  }
  return {
    draft,
    getScene: () => draft.scene,
    async setSpine(spine) {
      write({...draft.scene, spine});
      draft.previewMotion = !!spine;
    },
    async editSpine(target, name, property, edits) {
      const motion = draft.scene.spine;
      if (!motion) throw new Error('No bound Spine animation');
      write({...draft.scene, spine: replaceSpineKeys(motion, target, name, property, edits)});
      draft.previewMotion = true;
    },
    addElements(inputs, replace, select, insertion) {
      const current = draft.scene;
      const ids = new Set(replace ? [] : layerIndex(layersOf(current)).keys());
      const startZ = replace ? 0 : current.elements.length;
      const added = inputs.map((input, i) => {
        if (input.type === 'other') throw new Error('The "other" shape type is not available');
        const element = defaults.create(input.type, {...input, zIndex: input.zIndex ?? startZ + i}, current);
        if (ids.has(element.id)) throw new Error(`Duplicate element id: ${element.id}`);
        ids.add(element.id);
        return element;
      });
      if (replace) {
        write(normalizeSceneLayers({...current, elements: added, layers: undefined, spine: null}));
        draft.resetScope = true;
        draft.selection = [];
      } else if (added.length) {
        const target = insertion ?? insertionTarget(current, selection(), scope());
        let next = insertLayers(current, {elements: added, layers: added.map(e => elementLayer(e.id))}, target.parentId, target.beforeId);
        const keys = new Map(inputs.flatMap((input,i) => input.zIndex === undefined ? [] : [[added[i].id, input.zIndex] as const]));
        if (keys.size) next = sortLayersByElements({...next, elements: next.elements.map(e => keys.has(e.id) ? {...e,zIndex:keys.get(e.id)!} : e)});
        write(next);
      }
      if (select && added.length) draft.selection = [added[added.length - 1].id];
      const byId = new Map(draft.scene.elements.map(e => [e.id,e]));
      return {ok:true, count:added.length, elements:added.map(e => byId.get(e.id)!)};
    },
    editLayers(command) {
      const current = draft.scene;
      let ids: string[] = [];
      switch (command.kind) {
        case 'group': {
          const id = command.id ?? crypto.randomUUID();
          write(groupLayers(current,command.ids,id,command.name ?? defaults.groupName));
          ids = [id];
          break;
        }
        case 'ungroup': write(ungroupLayers(current,command.ids)); break;
        case 'patch': write(patchLayer(current,command.id,command.patch)); break;
        case 'remove': write(removeLayers(current,command.ids)); break;
        case 'move': write(moveLayers(current,command.ids,command.parentId,command.beforeId)); break;
        case 'translate': write({...current,elements:translateSelection(current.elements,selectedLeafIds(current,command.ids),command.dx,command.dy)}); break;
        case 'duplicate': {
          const fragment = cloneLayers(copyLayers(current,command.ids),()=>crypto.randomUUID(),command.dx,command.dy);
          const target = insertionTarget(current,command.ids,scope());
          write(insertLayers(current,fragment,target.parentId,target.beforeId));
          ids = fragment.layers.map(n => n.id);
          break;
        }
      }
      return {ok:true, ids, count: sameValue(current,draft.scene) ? 0 : 1};
    },
    updateElements: updates => defaults.update(updates,draft.scene,write),
    removeElements(ids) {
      const existing = new Set(draft.scene.elements.map(e => e.id));
      const missing = ids.find(id => !existing.has(id));
      if (missing) return {ok:false,error:`Element not found: ${missing}`};
      if (ids.length) write(removeLayers(draft.scene,ids));
      return {ok:true,count:new Set(ids).size};
    },
    setSelection(id) {
      const ids = Array.isArray(id) ? id : id === null ? [] : [id];
      const index = layerIndex(layersOf(draft.scene));
      const missing = ids.find(value => !index.has(value));
      if (missing) return {ok:false,error:`Layer not found: ${missing}`};
      draft.selection = [...new Set(ids)];
      return {ok:true};
    },
    setCanvas(patch) {
      const canvas = {...draft.scene.canvas};
      if (patch.width !== undefined) canvas.width = Math.round(patch.width);
      if (patch.height !== undefined) canvas.height = Math.round(patch.height);
      if (patch.mask) canvas.mask = {...defaults.mask(canvas),...patch.mask};
      if (patch.background !== undefined) draft.background = patch.background;
      write({...draft.scene,canvas});
      return {ok:true};
    },
    clearCanvas() {
      write(defaults.empty());
      draft.resetScope = draft.cleared = true;
      draft.selection = [];
      return {ok:true};
    },
    async importSource(type,content,name) {
      const {scene,warnings} = await defaults.load(type,content,name || `webmcp.${type}`);
      write(scene);
      draft.imported = warnings;
      draft.resetScope = true;
      draft.selection = [];
      return {ok:true,warnings};
    }
  };
}
