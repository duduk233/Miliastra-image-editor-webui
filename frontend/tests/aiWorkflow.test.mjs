import {readFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadEditor} from './loadEditor.mjs';

const {registerEditorTools} = await loadEditor('webmcp');
const {createSceneDraft} = await loadEditor('sceneDraft');
const {createReviewStore,createNote} = await loadEditor('artReview');
const original = JSON.parse(readFileSync(new URL('../../demo/shuttle-hatch.json',import.meta.url)));
function editor(t) {
  const review=createReviewStore();
  let scene = structuredClone(original), revision = 10, busy = false;
  const tools = new Map();
  const old = globalThis.document;
  globalThis.document = {modelContext:{registerTool(tool){tools.set(tool.name,tool);}}};
  const validate = t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true,animationValid:true,warnings:[]}));
  const dispose = registerEditorTools(()=>({
    review,...createSceneDraft(scene,{selection:['canopy'],scope:null,groupName:'group',empty:()=>({...scene,elements:[],layers:[],spine:null})}),
    context:()=>({revision,selection:['canopy'],busy}),
    publish: draft=>{scene=draft.scene;revision++;return scene;}
  }));
  t.after(()=>{dispose();globalThis.document=old;});
  const call=(name,args={},signal)=>tools.get(name).execute(args,{signal});
  return {review,call,validate,scene:()=>scene,busy:v=>{busy=v;},manual:next=>{scene=next;revision++;}};
}
const step=(tool,args)=>({tool,args});
const rename=step('update_layer',{id:'canopy',name:'New canopy'});
const move=step('translate_layers',{ids:['canopy'],dx:20});
const edit=step('edit_spine_keys',{target:'bones',name:'hinge',property:'rotate',edits:[{time:1.1,key:{value:-55}}]});
const apply=(call,operations,args={})=>call('apply_operations',{baseRevision:10,operations,...args});

const mark={type:'arrow',from:{x:120,y:60},to:{x:130,y:52}};
const protectedNote=()=>({...createNote(original,mark),targetIds:['canopy'],intent:'protect'});

test('annotation tools share live notes, isolate artwork and reject stale replies and confirmations',async t=>{
  const {review,call,scene}=editor(t);
  const add={action:'add',baseRevision:10,reviewRevision:0,note:{...mark,targetIds:['canopy'],text:'move it'}};
  const added=await call('update_annotation',add);
  assert.equal(added.ok,true,JSON.stringify(added));
  assert.deepEqual(added.notes[0].delta,{dx:10,dy:-8});
  assert.equal(added.notes[0].author,'ai');
  assert.equal((await call('get_editor_context')).annotationCount,1);
  const reply={action:'reply',baseRevision:10,reviewRevision:1,id:added.notes[0].id,reply:'moved',status:'changed'};
  assert.equal((await call('update_annotation',{...reply,status:'confirmed'})).ok,false);
  assert.equal((await call('update_annotation',reply)).notes[0].reply,'moved');
  assert.equal((await call('update_annotation',reply)).code,'REVIEW_CONFLICT');
  assert.equal((await call('update_annotation',{...reply,baseRevision:9})).code,'REVISION_CONFLICT');
  assert.equal((await call('get_annotations')).revision,10);
  assert.deepEqual(scene(),original);
  assert.equal(review.get().baseline,scene());
  review.save([{...review.get().notes[0],status:'confirmed'}],scene());
  assert.equal((await call('update_annotation',{...reply,reviewRevision:3})).ok,false);
  assert.equal((await call('get_annotations')).notes[0].status,'confirmed');
});

test('malformed annotations, unknown targets and AI protection requests never write',async t=>{
  const {call}=editor(t);
  for(const fields of [{type:'freehand'},{from:{x:-1,y:2}},{to:null},{targetIds:['absent']},{referenceId:'absent'},
    {intent:'protect'},{color:'blue'},{text:'a'.repeat(2001)}]) {
    const res=await call('update_annotation',{action:'add',baseRevision:10,reviewRevision:0,note:{...mark,text:'ok',...fields}});
    assert.equal(res.ok,false,JSON.stringify(res));
  }
  assert.equal((await call('get_annotations')).reviewRevision,0);
});

test('protected groups block old plans, direct changes, history and whole scene replacement',async t=>{
  const {review,call,scene}=editor(t);
  const plan=await apply(call,[move],{dryRun:true});
  review.save([protectedNote()],scene());
  assert.deepEqual((await call('get_editor_context')).protectedIds,['canopy']);
  assert.equal((await call('apply_operations',{baseRevision:10,planId:plan.planId})).code,'PROTECTED_LAYER');
  assert.equal((await call('update_layer',{id:'canopy',visible:false})).code,'PROTECTED_LAYER');
  assert.equal((await call('undo')).code,'PROTECTED_LAYER');
  assert.equal((await call('redo')).code,'PROTECTED_LAYER');
  assert.equal((await call('clear_canvas')).code,'ACTIVE_REVIEW');
  assert.deepEqual(scene(),original);
  assert.equal((await call('translate_layers',{ids:['lamp'],dx:1})).ok,true);
});

test('protection added while validation runs stops the in-flight edit',async t=>{
  const {review,call,validate,scene}=editor(t);
  validate.mock.mockImplementationOnce(async()=>{
    review.save([protectedNote()],scene());
    return Response.json({ok:true,animationValid:true,warnings:[]});
  });
  assert.equal((await apply(call,[move])).code,'PROTECTED_LAYER');
  assert.deepEqual(scene(),original);
});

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
