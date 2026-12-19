import type { SceneDocument, SceneElement } from './App';
import type { CanvasRegion } from './webmcp';
import { selectionBounds } from './editorSelection';
import { flattenLayers, layerIndex, layersOf, rootSelection, visibleElements } from './sceneLayers';
import { fillActive, luaMaskActive } from './luaMask';
import { sameValue } from './sameValue';

type Args = Record<string, unknown>;
const has = (obj:object,key:string) => Object.prototype.hasOwnProperty.call(obj,key);
const text = {type:'string',minLength:1};
export const regionSchema = {
  type:'object',required:['x','y','width','height'],additionalProperties:false,
  properties:{x:{type:'number'},y:{type:'number'},width:{type:'number',minimum:1},height:{type:'number',minimum:1}},
  description:'Top-left canvas coordinates in pixels.'
};
export const inspectProperties = {
  ids:{type:'array',minItems:1,maxItems:1000,items:text,description:'Layer IDs. Groups expand to their descendants.'},
  selection:{type:'boolean',description:'Expand current selection instead of ids.'},
  region:regionSchema,details:{type:'boolean',description:'Include geometry, text, masks and asset settings.'},
  offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:1000,description:'Element page size, default 20.'},
  animation:text,bone:text,slot:text,property:{...text,description:'With bone or slot, inspect just this track, e.g. rotate.'}
};

export function parseRegion(value:unknown): CanvasRegion | undefined {
  if (value===undefined) return;
  if (!value || typeof value!=='object' || Array.isArray(value)) throw new Error('Expected region object');
  const region=value as CanvasRegion;
  for (const key of ['x','y','width','height'] as const) {
    if (!Number.isFinite(region[key])) throw new Error(`region.${key} must be finite`);
  }
  if (region.width<1 || region.height<1) throw new Error('region width/height must be at least 1');
  return region;
}

export function inRegion(element:SceneElement,region:CanvasRegion) {
  const box=selectionBounds([element])!;
  return box.x+box.width>=region.x && box.x<=region.x+region.width &&
    box.y+box.height>=region.y && box.y<=region.y+region.height;
}

function motionInfo(scene:SceneDocument, args:Args) {
  const {bone,slot,property,animation}=args;
  for (const [key,value] of Object.entries({bone,slot,property,animation})) {
    if (value!==undefined && (typeof value!=='string'||!value)) throw new Error(`Expected non-empty ${key}`);
  }
  if ((bone && slot) || !!(bone || slot)!==!!property) throw new Error('Specify bone or slot with property');
  const motion=scene.spine;
  if (!motion) {
    if (animation || property) throw new Error('Scene has no Spine motion');
    return null;
  }
  const clip=(animation ?? motion.animation) as string, animations=motion.skeleton.animations;
  if (!has(animations,clip)) throw new Error(`Unknown animation: ${clip}`);
  if (!property) return {animation:clip,loop:motion.loop??true,bindingCount:motion.bindings.length,
    bindings:motion.bindings.slice(0,50),bindingsTruncated:motion.bindings.length>50};
  const target=bone ? 'bones':'slots', name=(bone || slot) as string;
  const lanes=(animations[clip] as Record<string,Record<string,Args>>)?.[target];
  const lane=lanes && has(lanes,name) && lanes[name];
  const keys=lane && has(lane,property as string) && lane[property as string];
  if (!Array.isArray(keys)) throw new Error(`Missing Spine track: ${name}.${property}`);
  return {animation:clip,track:{target,name,property,keyCount:keys.length,keys:keys.slice(0,500),keysTruncated:keys.length>500}};
}

function counts(values:string[]) {
  const result=new Map<string,number>();
  for (const value of values) result.set(value,(result.get(value)??0)+1);
  return [...result].sort((a,b)=>b[1]-a[1]);
}

export function inspectScene(scene:SceneDocument,args:Args,selection:readonly string[]=[]) {
  for (const key of ['selection','details']) {
    if (args[key]!==undefined && typeof args[key]!=='boolean') throw new Error(`Expected boolean ${key}`);
  }
  const {ids,limit=20,offset=0}=args;
  if (typeof limit!=='number'||!Number.isInteger(limit)||limit<1||limit>1000 ||
      typeof offset!=='number'||!Number.isSafeInteger(offset)||offset<0) throw new Error('Invalid limit or offset');
  if (ids!==undefined && (!Array.isArray(ids)||!ids.length||ids.length>1000||ids.some(id=>typeof id!=='string'||!id))) {
    throw new Error('Expected 1–1000 layer IDs');
  }
  if (ids && args.selection) throw new Error('Use ids or selection, not both');
  const spine=motionInfo(scene,args);
  if (args.property && !ids && !args.selection && !args.region) return {ok:true,spine};
  const layers=layersOf(scene), index=layerIndex(layers), region=parseRegion(args.region);
  const requested=ids ?? (args.selection ? selection.filter(id=>index.has(id)) : null);
  const roots=requested && rootSelection(layers,requested);
  const allowed=roots && new Set(flattenLayers(roots.map(id=>index.get(id)!.node)));
  const matched=scene.elements.filter(e=>(!allowed||allowed.has(e.id)) && (!region||inRegion(e,region)));
  const visible=matched.filter(e=>index.get(e.id)?.visible);
  const palette=counts(matched.map(e=>e.color));
  const elements=matched.slice(offset,offset+limit).map(e=>{
    const {node,visible,locked,parentId}=index.get(e.id)!;
    const fields=args.details ? {...e,ownVisible:node.visible,ownLocked:node.locked} :
      {id:e.id,name:e.name,type:e.type,zIndex:e.zIndex,color:e.color};
    return {...fields,parentId,visible,locked};
  });
  const groups=roots?.map(id=>{
    const {node,parentId,visible,locked}=index.get(id)!;
    return {id,parentId,visible,locked,kind:node.kind,...(node.kind==='group'?{name:node.name}: {})};
  });
  return {ok:true,canvas:scene.canvas,spine,layers:groups,total:scene.elements.length,matched:matched.length,
    summary:{visible:visible.length,hidden:matched.length-visible.length,locked:matched.filter(e=>index.get(e.id)?.locked).length,
      types:Object.fromEntries(counts(matched.map(e=>e.type))),palette:Object.fromEntries(palette.slice(0,32)),
      colorCount:palette.length,bounds:selectionBounds(matched),visibleBounds:selectionBounds(visible)},
    offset,count:elements.length,nextOffset:offset+elements.length<matched.length ? offset+elements.length:null,elements};
}

// Keep counts exact while bounding the amount of artwork sent back to the client.
function changes<T extends object>(before:Map<string,T>,after:Map<string,T>) {
  const added:string[]=[], removed:string[]=[], modified:{id:string;fields:string[]}[]=[];
  for (const [id,a] of before) {
    const b=after.get(id);
    if (!b) removed.push(id);
    else if (!sameValue(a,b)) modified.push({id,fields:changedFields(a,b)});
  }
  for (const id of after.keys()) if (!before.has(id)) added.push(id);
  const counts={added:added.length,removed:removed.length,modified:modified.length};
  return {counts,added:added.slice(0,50),removed:removed.slice(0,50),modified:modified.slice(0,50),
    truncated:Math.max(...Object.values(counts))>50};
}

function changedFields(a:object,b:object) {
  return [...new Set([...Object.keys(a),...Object.keys(b)])].filter(key=>!sameValue((a as Args)[key],(b as Args)[key]));
}

function indexScene(scene:SceneDocument) {
  const positions=new Map<string|null,number>();
  const layers=new Map([...layerIndex(layersOf(scene))].map(([id,{node,parentId}])=>{
    const position=positions.get(parentId)??0;
    positions.set(parentId,position+1);
    return [id,{kind:node.kind,name:node.kind==='group'?node.name:undefined,parentId,position,visible:node.visible,locked:node.locked}];
  }));
  return {layers,elements:new Map(scene.elements.map(e=>[e.id,e])),bindings:new Map(scene.spine?.bindings.map(b=>[b.layerId,b]))};
}

export function compareScenes(before:SceneDocument,after:SceneDocument) {
  const a=indexScene(before), b=indexScene(after);
  return {equal:sameValue(before,after),elementCount:after.elements.length,delta:after.elements.length-before.elements.length,
    elements:changes(a.elements,b.elements),layers:changes(a.layers,b.layers),bindings:changes(a.bindings,b.bindings),
    canvas:changedFields(before.canvas,after.canvas),spine:changedFields(before.spine??{},after.spine??{}),
    meta:changedFields(before.meta,after.meta),libraryChanged:!sameValue(before.library,after.library)};
}

/** Format-specific advice only. The API validates the complete scene and compiles motion. */
export function analyzeScene(scene:SceneDocument) {
  const all=scene.elements,visible=visibleElements(scene),mask=scene.canvas.mask;
  const formats=Object.fromEntries(['json','lua','svg','css','png','gia','container-node'].map(name=>
    [name,{blockers:[] as string[],warnings:[] as string[]}]));
  for (const name of ['svg','css','png','gia','container-node']) {
    const {blockers,warnings}=formats[name];
    if (scene.spine) warnings.push('Setup pose only. Use JSON or Lua for motion.');
    if (name==='container-node') {
      if (!all.length) blockers.push('Requires at least one element.');
      if (mask?.enabled && mask.shapeType!==1) blockers.push('Requires a rectangular canvas mask.');
      if (all.some(e=>['textbox','prefab','other'].includes(e.type))) blockers.push('Unsupported textbox, prefab or other control.');
    } else {
      if (visible.some(e=>luaMaskActive(e.luaMask))) blockers.push('Visible masks require Lua or container-node.');
      if (visible.some(e=>e.type==='prefab')) blockers.push('Visible prefabs require Lua.');
    }
  }
  if (visible.some(e=>e.type==='ring')) formats.svg.warnings.push('SVG omits rings.');
  if (visible.some(e=>e.type==='image'&&e.imageTint&&e.imageType!=='stretch')) formats.svg.warnings.push('Basic image tint is lost.');
  if (all.some(e=>e.type==='textbox'&&fillActive(e.luaMask))) formats.lua.blockers.push('Textboxes cannot use progress fill.');
  if (all.some(e=>e.type!=='textbox'&&fillActive(e.luaMask))) formats.lua.warnings.push('Use separate templates: IMAGE_PREFAB_ID = imageWithoutFill and FILL_IMAGE_PREFAB_ID = imageWithFill (progress fill enabled).');
  if (all.some(e=>e.type==='other'&&luaMaskActive(e.luaMask))) formats.lua.blockers.push('Unsupported masked control.');
  return {elementCount:all.length,visibleElementCount:visible.length,visibleBounds:selectionBounds(visible),formats};
}
