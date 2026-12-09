import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function load(name) {
  const source=readFileSync(new URL(`../src/${name}.ts`,import.meta.url),'utf8');
  const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.ESNext}}).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
}
const {sampleSpine,replaceSpineKeys,poseLayers}=await load('spineMotion');
const {copyLayers,cloneLayers,insertLayers,removeLayers}=await load('sceneLayers');
const scene=JSON.parse(readFileSync(new URL('../../demo/spine-hatch.json',import.meta.url)));

test('two Spine source key edits preserve the original scene and fail atomically',()=>{
  const source=scene.spine;
  const edits=[.75,1.25].map(time=>({time,key:{value:-45}}));
  const updated=replaceSpineKeys(source,'bones','hinge','rotate',edits);
  const keys=m=>m.skeleton.animations[m.animation].bones.hinge.rotate.map(k=>k.value);
  assert.deepEqual(keys(updated),[0,-45,-45,0]);
  assert.throws(()=>replaceSpineKeys(source,'bones','hinge','rotate',[edits[0],{time:99,key:{value:0}}]));
  assert.deepEqual(keys(source),[0,-35,-35,0]);
});

test('steps hold until the exact key and sibling reordering leaves intervening layers in place',()=>{
  const rest=[1,0,0,1,0,0,1,1,1,1,true,0];
  const right=[...rest];right[4]=80;right[10]=false;
  const clip={frames:[[0,[rest]],[1,[right],[rest]]]};
  assert.deepEqual(sampleSpine(clip,.999),[rest]);assert.deepEqual(sampleSpine(clip,1),[right]);
  const group=id=>({id,kind:'group',children:[{kind:'element',id:id+'-leaf'}]});
  const upper=[...rest];upper[11]=1;
  assert.deepEqual([...poseLayers([group('a'),{kind:'element',id:'static'},group('b')],['a','b'],[upper,rest]).keys()],['b-leaf','static','a-leaf']);
});

test('duplicating a bound group copies its hinge offset and removing the last binding clears the animation',()=>{
  const fragment=copyLayers(scene,['cockpit']);let n=0;
  const clone=cloneLayers(fragment,()=>`copy-${++n}`,12,7);
  const pasted=insertLayers(scene,clone,null);
  assert.equal(pasted.spine.bindings.length,2);
  assert.deepEqual(pasted.spine.bindings[1],{layerId:clone.layers[0].id,bone:'hinge',offset:[12,7]});
  assert.equal(removeLayers(pasted,['cockpit',clone.layers[0].id]).spine,null);
});
