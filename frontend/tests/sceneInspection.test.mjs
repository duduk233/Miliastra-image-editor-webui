import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadEditor} from './loadEditor.mjs';

const {inspectScene,compareScenes,analyzeScene}=await loadEditor('sceneInspection');
const scene=JSON.parse(readFileSync(new URL('../../demo/shuttle-hatch.json',import.meta.url)));

test('group inspection expands once, respects inherited flags and paginates descendants',()=>{
  const copy=structuredClone(scene), group=copy.layers.find(n=>n.id==='canopy');
  group.visible=false;
  group.locked=true;
  const query=inspectScene(copy,{selection:true,limit:2,details:true},[group.id,group.children[0].id]);
  assert.equal(query.matched,group.children.length);
  assert.equal(query.summary.locked,query.matched);
  assert.equal(query.summary.visibleBounds,null);
  assert.equal(query.elements[0].ownVisible,true);
  assert.equal(query.elements[0].visible,false);
  assert.equal(query.nextOffset,2);
  assert.equal(query.layers.length,1);
  assert.throws(()=>inspectScene(scene,{ids:['absent']}),/not found/);
});

test('one motion track does not include other tracks, elements or library data',()=>{
  const args={bone:'hinge',property:'rotate'};
  const result=inspectScene(scene,args);
  assert.deepEqual(result.spine.track.keys,scene.spine.skeleton.animations[scene.spine.animation].bones.hinge.rotate);
  assert(!result.elements && !result.spine.skeleton && !result.library);
  assert.throws(()=>inspectScene(scene,{...args,slot:'lamp'}),/bone or slot/);
  assert.throws(()=>inspectScene({...scene,spine:null},args),/no Spine/);
});

test('scaled and rotated textbox bounds match local queries; hidden masks do not block PNG',()=>{
  const element={...scene.elements[0],x:100,y:100,width:60,height:20,rotation:90,rotationY:0,
    type:'textbox',textBox:{scaleX:2},luaMask:{enabled:true}};
  const copy={...scene,spine:null,elements:[element],layers:undefined};
  const local=inspectScene(copy,{region:{x:95,y:148,width:10,height:2}});
  assert.deepEqual(local.summary.bounds,{x:90,y:40,width:20,height:120});
  assert.equal(analyzeScene(copy).formats.png.blockers.length,1);
  copy.layers=[{id:element.id,kind:'element',visible:false,locked:false}];
  assert.equal(analyzeScene(copy).formats.png.blockers.length,0);
  assert.equal(analyzeScene(copy).formats['container-node'].blockers.length,1);
});

test('only active progress fills require an enabled Lua image template',()=>{
  const luaMask={enabled:false,enableFill:true,fillType:'radial360'};
  const copy={...scene,spine:null,elements:[{...scene.elements[0],type:'ring',luaMask}],layers:undefined};
  const needsFill=()=>analyzeScene(copy).formats.lua.warnings.some(s=>s.includes('FILL_IMAGE_PREFAB_ID'));
  assert.equal(needsFill(),false);
  luaMask.enabled=true;
  assert.equal(needsFill(),true);
  luaMask.fillType='unused';
  assert.equal(needsFill(),false);
});

test('diff identifies group names and changed fields without returning the whole animation',()=>{
  const copy=structuredClone(scene);
  copy.layers[2].name='New name';
  for(const e of copy.elements) e.x+=10;
  const diff=compareScenes(scene,copy);
  assert.deepEqual(diff.layers.modified,[{id:'canopy',fields:['name']}]);
  assert.equal(diff.elements.counts.modified,copy.elements.length);
  assert.deepEqual(diff.elements.modified[0].fields,['x']);
  assert.equal(diff.elements.modified.length,Math.min(50,copy.elements.length));
  assert.deepEqual(diff.spine,[]);
});
