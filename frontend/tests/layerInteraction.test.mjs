import assert from 'node:assert/strict';
import test from 'node:test';
import { loadEditor } from './loadEditor.mjs';
const {toggleLayerFlag, layerSelection, layersAtPoint, nextHit} = await loadEditor('layerInteraction');
const {layerIndex, elementLayer} = await loadEditor('sceneLayers');
const leaf = (id, patch={}) => ({...elementLayer(id), ...patch});
const scene = {
  elements:['base','a','b','c'].map((id,zIndex)=>({id,zIndex,x:40,y:40,width:20,height:6,rotation:id==='b'?90:0})),
  layers:[leaf('base'),{id:'g',name:'Body',kind:'group',visible:true,locked:false,children:[leaf('a'),leaf('b'),leaf('c',{locked:true})]}],
  spine:{bindings:[{layerId:'g'}]}
};

test('mixed flags converge and a selected parent preserves explicit child overrides',()=>{
  const locked=toggleLayerFlag(scene,['a','c'],'locked');
  assert.equal(layerSelection(locked,['a','c']).locked,true);
  const restored=toggleLayerFlag(toggleLayerFlag(scene,['g','c'],'locked'),['g','c'],'locked');
  assert.deepEqual(restored,scene);
  const hidden=toggleLayerFlag(scene,['a','b'],'visible');
  const visible=toggleLayerFlag(hidden,['a','b','c'],'visible');
  assert.deepEqual(visible,scene);
  assert.equal(hidden.layers[1].children[2].visible,true);
});
test('group controls reflect adjacency, ancestors and animation loss before executing',()=>{
  assert.equal(layerSelection(scene,['c','a']).canGroup,false);
  assert.equal(layerSelection(scene,['a','base']).canGroup,false);
  assert.equal(layerSelection(scene,['b','a']).canGroup,true);
  assert.equal(layerSelection(scene,['g','base']).canUngroup,false);
  assert.deepEqual(layerSelection(scene,['a','g']).animated,['Body']);
});
test('deep selection cycles across overlapping rotated elements, respecting locks and isolation',()=>{
  const at=(x,y,scope=null)=>layersAtPoint(scene.elements,layerIndex(scene.layers),scope,{x,y});
  const hits=at(40,40);
  assert.deepEqual(hits.map(e=>e.id),['b','a','base']);
  assert.equal(nextHit(hits,'base'),'b');
  assert.equal(nextHit(hits,'b'),'a');
  assert.deepEqual(at(49,40,'g').map(e=>e.id),['a']);
  assert.deepEqual(at(40,49,'g').map(e=>e.id),['b']);
  assert.equal(nextHit(at(0,0),'b'),null);
});
