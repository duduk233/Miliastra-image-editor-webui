import {readFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadEditor} from './loadEditor.mjs';

const {registerEditorTools} = await loadEditor('webmcp');
const {createSceneDraft} = await loadEditor('sceneDraft');
const original = JSON.parse(readFileSync(new URL('../../demo/shuttle-hatch.json',import.meta.url)));
function editor(t) {
  let scene = structuredClone(original), revision = 10, busy = false;
  const tools = new Map();
  const old = globalThis.document;
  globalThis.document = {modelContext:{registerTool(tool){tools.set(tool.name,tool);}}};
  const validate = t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true,animationValid:true,warnings:[]}));
  const dispose = registerEditorTools(()=>({
    ...createSceneDraft(scene,{selection:['canopy'],scope:null,groupName:'group'}),
    context:()=>({revision,selection:['canopy'],busy}),
    publish: draft=>{scene=draft.scene;revision++;return scene;}
  }));
  t.after(()=>{dispose();globalThis.document=old;});
  const call=(name,args={},signal)=>tools.get(name).execute(args,{signal});
  return {call,validate,scene:()=>scene,busy:v=>{busy=v;},manual:next=>{scene=next;revision++;}};
}
const step=(tool,args)=>({tool,args});
const rename=step('update_layer',{id:'canopy',name:'New canopy'});
const move=step('translate_layers',{ids:['canopy'],dx:20});
const edit=step('edit_spine_keys',{target:'bones',name:'hinge',property:'rotate',edits:[{time:1.1,key:{value:-55}}]});
const apply=(call,operations,args={})=>call('apply_operations',{baseRevision:10,operations,...args});

test('dry run stages layer and motion changes; commit uses exact generated IDs once',async t=>{
  const {call,scene}=editor(t);
  const ctx=await call('get_editor_context');
  assert.deepEqual(ctx.selection,['canopy']);
  const draft=await apply(call,[move,edit,step('duplicate_layers',{ids:['canopy']})],{dryRun:true});
  assert.equal(draft.ok,true,JSON.stringify(draft));
  const id=draft.results[2].ids[0];
  assert.deepEqual(scene(),original);
  assert.equal((await call('validate_scene',{planId:draft.planId})).elementCount,draft.elementCount);
  const result=await call('apply_operations',{baseRevision:10,planId:draft.planId});
  assert.equal(result.revision,11);
  assert(scene().spine.bindings.some(b=>b.layerId===id));
  assert.deepEqual((await call('compare_scene',{fromRevision:10})).changes,draft.changes);
  assert.equal((await call('apply_operations',{baseRevision:10,planId:draft.planId})).code,'REVISION_CONFLICT');
  assert.equal((await call('revert_edit',{editId:result.editId,baseRevision:11})).revision,12);
  assert.deepEqual(scene(),original);
});

test('invalid operations, nested bound groups, rejected validation and budgets never publish',async t=>{
  const {call,scene,validate}=editor(t);
  for(const bad of [step('move_layers',{ids:['lamp'],parentId:'canopy'}),step('clear_canvas',{}),
    step('update_elements',{updates:[{id:'bad',x:1,opactiy:.8}]}),
    step('update_layer',{id:'missing',visible:false}),step('set_canvas',{width:640,background:'transparent'})]) {
    const failed=await apply(call,[move,bad]);
    assert.equal(failed.code,'OPERATION_FAILED',JSON.stringify(failed));
    assert.equal(failed.index,1);
  }
  assert.equal((await apply(call,[move],{maxElements:1})).code,'ELEMENT_BUDGET');
  assert.equal(validate.mock.callCount(),0);
  validate.mock.mockImplementationOnce(async()=>Response.json({detail:'invalid binding'},{status:400}));
  assert.equal((await apply(call,[rename,edit])).code,'INVALID_SCENE');
  assert.deepEqual(scene(),original);
});

test('busy, cancelled and late writes do not overwrite newer work',async t=>{
  const {call,manual,busy,scene,validate}=editor(t);
  busy(true);
  assert.equal((await call('translate_layers',move.args)).code,'EDITOR_BUSY');
  busy(false);
  const abort = new AbortController();
  abort.abort();
  assert.equal((await call('translate_layers',move.args,abort.signal)).code,'CANCELLED');
  const newer={...original,canvas:{...original.canvas,width:555}};
  validate.mock.mockImplementationOnce(async()=>{manual(newer);return Response.json({ok:true});});
  assert.equal((await call('translate_layers',move.args)).code,'REVISION_CONFLICT');
  assert.equal(scene(),newer);
  assert.equal((await call('undo',{baseRevision:10})).code,'REVISION_CONFLICT');
});

test('selective revert preserves independent changes and refuses overlapping writes',async t=>{
  const {call,scene,manual}=editor(t);
  const first=await apply(call,[move]);
  manual({...scene(),canvas:{...scene().canvas,height:123}});
  const reverted=await call('revert_edit',{editId:first.editId,baseRevision:12});
  assert.equal(reverted.ok,true);
  assert.equal(scene().canvas.height,123);
  assert.deepEqual(scene().elements,original.elements);
  const other=await call('translate_layers',move.args);
  await call('translate_layers',move.args);
  const after=scene();
  assert.equal((await call('revert_edit',{editId:other.editId,baseRevision:15})).code,'EDIT_CONFLICT');
  assert.equal(scene(),after);
});

test('plans are bounded, do not leak to other commands, and expire even after returning to identical artwork',async t=>{
  const {call,manual,scene}=editor(t);
  const first=await apply(call,[move],{dryRun:true});
  for(let i=0;i<4;i++) await apply(call,[move],{dryRun:true});
  assert.equal((await call('inspect_scene',{planId:first.planId})).code,'UNKNOWN_PLAN');
  const {planId}=await apply(call,[move],{dryRun:true});
  assert.equal((await call('update_layer',{...rename.args,planId})).ok,false);
  assert.equal((await call('update_layer',{...rename.args,visble:false})).ok,false);
  assert.deepEqual(scene(),original);
  manual({...scene(),canvas:{...scene().canvas,width:10}});
  manual(original);
  assert.equal((await call('apply_operations',{planId,baseRevision:12})).code,'REVISION_CONFLICT');
  assert.equal((await call('inspect_scene',{planId})).code,'REVISION_CONFLICT');
  assert.equal(scene(),original);
});
