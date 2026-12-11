import test from 'node:test';
import assert from 'node:assert/strict';
import {loadEditor} from './loadEditor.mjs';

const {registerEditorTools} = await loadEditor('webmcp');
const {createSceneDraft} = await loadEditor('sceneDraft');

const element=(id,extra={})=>({id,name:id,type:'rectangle',x:10,y:10,width:10,height:10,rotation:0,
  color:'#ffffff',opacity:1,zIndex:0,isBackground:false,...extra});
const source={
  canvas:{width:200,height:100,background:'transparent'},
  meta:{sourceType:'json',sourceName:'scope',warnings:[]},
  library:{},
  elements:[element('a'),element('b'),element('c'),element('d')],
  layers:[
    {kind:'group',id:'outer',name:'Outer',visible:true,locked:false,children:[
      {kind:'group',id:'inner',name:'Inner',visible:true,locked:false,children:[
        {kind:'element',id:'a',visible:true,locked:false},
        {kind:'element',id:'b',visible:true,locked:false}]},
      {kind:'group',id:'plain',name:'Plain',visible:true,locked:false,children:[
        {kind:'element',id:'c',visible:true,locked:false}]}]},
    {kind:'group',id:'other',name:'Other',visible:true,locked:false,children:[
      {kind:'element',id:'d',visible:true,locked:false}]}
  ],
  spine:{animation:'wiggle',loop:true,origin:[100,50],bindings:[{layerId:'inner',bone:'root'}],
    skeleton:{skeleton:{spine:'4.2.00'},bones:[{name:'root'}],
      animations:{wiggle:{bones:{root:{rotate:[{value:0},{time:1,value:10}]}}}}}}
};

function editor(t, options={}) {
  let scene=structuredClone(source), revision=10, busy=false;
  let aiScope=options.scope===undefined?'outer':options.scope;
  const tools=new Map(), edits=[], binders=[];
  const old=globalThis.document;
  globalThis.document={modelContext:{registerTool(tool){tools.set(tool.name,tool);}}};
  const fetchMock=t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true,animationValid:true,warnings:[]}));
  const create=(type,input,current)=>({
    id:input.id??crypto.randomUUID(), name:input.name??type, type,
    x:input.x??current.canvas.width/2, y:input.y??current.canvas.height/2,
    width:input.width??10, height:input.height??10, rotation:input.rotation??0,
    rotationX:input.rotationX??0, rotationY:input.rotationY??0,
    color:input.color??'#ffffff', opacity:input.opacity??1,
    zIndex:input.zIndex??current.elements.length, isBackground:input.isBackground??false,
    ...(input.textBox?{textBox:input.textBox}:{}), ...(input.luaMask!==undefined?{luaMask:input.luaMask}:{})
  });
  const update=(updates,current,write)=>{
    let count=0;
    const elements=current.elements.map(element=>{
      const item=updates.find(candidate=>candidate.id===element.id);
      if (!item) return element;
      count++;
      return {...element,...item.patch,...(item.patch.textBox?{textBox:{...element.textBox,...item.patch.textBox}}:{})};
    });
    if (count) write({...current,elements});
    return {ok:true,count};
  };
  const dispose=registerEditorTools(()=>({
    ...createSceneDraft(scene,{selection:[],scope:null,groupName:'Group',create,update,
      mask:canvas=>({...canvas.mask}),empty:()=>({...source,elements:[],layers:[],spine:null}),
      load:async()=>({scene,warnings:[]})}),
    context:()=>({revision,selection:[],aiScope,busy}),
    publish:draft=>{scene=draft.scene;revision++;return scene;},
    onAiEdit:change=>edits.push(change),
    bindRevert:handler=>binders.push(handler)
  }));
  t.after(()=>{dispose();globalThis.document=old;});
  return {
    call:(name,args={},signal)=>tools.get(name).execute(args,{signal}),
    scene:()=>scene,
    edits,binders,fetchMock,
    revision:()=>revision,
    setScope:value=>{aiScope=value;},
    setBusy:value=>{busy=value;}
  };
}

test('scoped add, rename and dry run report only their own changed ids',async t=>{
  const {call,edits,binders,revision}=editor(t);
  const added=await call('add_elements',{parentId:'outer',elements:[
    {id:'new1',type:'rectangle'},{id:'new2',type:'rectangle'}]});
  assert.equal(added.ok,true,JSON.stringify(added));
  assert.equal(edits.length,1);
  assert.deepEqual([...edits[0].changedIds].sort(),['new1','new2']);
  assert.equal(edits[0].removed,0);
  assert.deepEqual(edits[0].before,source);
  assert.equal(edits[0].after.elements.length,source.elements.length+2);
  assert.equal(binders.length,1);

  const renamed=await call('update_layer',{id:'inner',name:'Renamed'});
  assert.equal(renamed.ok,true,JSON.stringify(renamed));
  assert.deepEqual([...edits[1].changedIds],['inner']);
  assert.equal(edits[1].removed,0);
  assert.equal(binders.length,1,'revert is bound once, not per edit');

  const plan=await call('apply_operations',{baseRevision:revision(),
    operations:[{tool:'update_layer',args:{id:'a',name:'A2'}}],dryRun:true});
  assert.equal(plan.ok,true,JSON.stringify(plan));
  assert.equal(edits.length,2,'dry run must not publish an AI edit');
  const committed=await call('apply_operations',{baseRevision:revision(),planId:plan.planId});
  assert.equal(committed.ok,true,JSON.stringify(committed));
  assert.deepEqual([...edits[2].changedIds],['a']);
});

test('scoped edits cannot touch parents, siblings, canvas, skeleton, undo or replace',async t=>{
  const {call,scene,edits}=editor(t);
  const refused=[
    ['update_layer',{id:'other',name:'Nope'}],
    ['update_element',{id:'d',x:1}],
    ['remove_elements',{ids:['d']}],
    ['add_element',{type:'rectangle'}],
    ['add_elements',{parentId:null,elements:[{type:'rectangle'}]}],
    ['add_elements',{parentId:'other',elements:[{type:'rectangle'}]}],
    ['remove_layers',{ids:['outer']}],
    ['move_layers',{ids:['outer'],parentId:null}],
    ['move_layers',{ids:['inner'],parentId:'other'}],
    ['ungroup_layers',{ids:['outer']}],
    ['group_layers',{ids:['d'],id:'grouped'}],
    ['update_layer',{id:'outer',visible:false}],
    ['update_layer',{id:'outer',locked:true}],
    ['set_canvas',{width:300}],
    ['set_elements',{elements:[]}],
    ['import_source',{sourceType:'json',content:'{"elements":[]}'}],
    ['clear_canvas',{}],
    ['undo',{}],
    ['redo',{}],
    ['edit_spine_keys',{target:'bones',name:'root',property:'rotate',edits:[{time:0,key:{value:1}}]}],
    ['set_spine_animation',{motion:null}]
  ];
  for (const [name,args] of refused) {
    const result=await call(name,args);
    assert.equal(result.code,'OUT_OF_SCOPE',`${name} ${JSON.stringify(result)}`);
    assert.deepEqual(scene(),source,`${name} must not publish`);
  }
  assert.equal(edits.length,0);

  assert.equal((await call('update_layer',{id:'outer',name:'Outer renamed'})).ok,true);
  assert.equal((await call('group_layers',{ids:['a','b'],id:'pair'})).ok,true);
  assert.equal((await call('move_layers',{ids:['c'],parentId:'outer'})).ok,true);
  assert.equal((await call('add_element',{type:'rectangle',parentId:'outer'})).ok,true);
  assert.equal((await call('remove_elements',{ids:['c']})).ok,true);
  assert.equal((await call('set_selection',{id:'d'})).ok,true,'selection is never restricted');
});

test('a batch that leaves the scope is rejected atomically with its index',async t=>{
  const {call,scene,edits}=editor(t);
  const result=await call('apply_operations',{baseRevision:10,operations:[
    {tool:'add_elements',args:{parentId:'outer',elements:[{type:'rectangle'}]}},
    {tool:'update_layer',args:{id:'d',name:'Nope'}}]});
  assert.equal(result.code,'OUT_OF_SCOPE',JSON.stringify(result));
  assert.equal(result.index,1);
  assert.deepEqual(scene(),source);
  assert.equal(edits.length,0);
  const forbidden=await call('apply_operations',{baseRevision:10,operations:[
    {tool:'set_canvas',args:{width:300}}]});
  assert.equal(forbidden.code,'OUT_OF_SCOPE');
  assert.equal(forbidden.index,0);
});

test('stale plans, scope switches and delayed writes fail with SCOPE_CONFLICT',async t=>{
  const {call,scene,edits,setScope,fetchMock}=editor(t);
  const plan=await call('apply_operations',{baseRevision:10,dryRun:true,
    operations:[{tool:'update_layer',args:{id:'inner',name:'Plan'}}]});
  assert.equal(plan.ok,true,JSON.stringify(plan));
  setScope(null);
  const commit=await call('apply_operations',{baseRevision:10,planId:plan.planId});
  assert.equal(commit.code,'SCOPE_CONFLICT',JSON.stringify(commit));
  assert.deepEqual(scene(),source);

  setScope('outer');
  fetchMock.mock.mockImplementationOnce(async()=>{setScope(null);return Response.json({ok:true});});
  const late=await call('update_layer',{id:'inner',name:'Late'});
  assert.equal(late.code,'SCOPE_CONFLICT',JSON.stringify(late));
  assert.deepEqual(scene(),source);
  assert.equal(edits.length,0);

  const free=editor(t,{scope:null});
  const freePlan=await free.call('apply_operations',{baseRevision:10,dryRun:true,
    operations:[{tool:'update_layer',args:{id:'inner',name:'Free'}}]});
  free.setScope('outer');
  assert.equal((await free.call('apply_operations',{baseRevision:10,planId:freePlan.planId})).code,
    'SCOPE_CONFLICT');
  assert.deepEqual(free.scene(),source);
});

test('changed ids include new subtrees and bindings, and count removals',async t=>{
  const {call,edits}=editor(t);
  const copied=await call('duplicate_layers',{ids:['inner'],dx:1,dy:1});
  assert.equal(copied.ok,true,JSON.stringify(copied));
  const copyId=copied.ids[0];
  const change=edits.at(-1);
  assert.equal(change.removed,0);
  assert.equal(change.changedIds.size,3,'new group, its two elements and the binding share three ids');
  assert(change.changedIds.has(copyId));
  for (const id of ['outer','plain','other','inner','a','b','c','d']) {
    assert.equal(change.changedIds.has(id),false,`${id} was not edited`);
  }
  assert(change.after.spine.bindings.some(binding=>binding.layerId===copyId));

  assert.equal((await call('remove_elements',{ids:['c']})).ok,true);
  const removed=edits.at(-1);
  assert.equal(removed.removed,1);
  assert.deepEqual([...removed.changedIds],['c']);
});

test('manual revert handler is registered once and reuses three-way protection',async t=>{
  const {call,edits,binders,scene,setScope}=editor(t);
  const first=await call('update_layer',{id:'inner',name:'First'});
  assert.equal(first.ok,true,JSON.stringify(first));
  const second=await call('update_layer',{id:'plain',name:'Second'});
  assert.equal(second.ok,true);
  assert.equal(binders.length,1);
  const revert=binders[0];
  const beforeManual=edits.length;

  const reverted=await revert(first.editId);
  assert.deepEqual(reverted,{ok:true});
  assert.equal(scene().layers[0].children[0].name,'Inner');
  assert.equal(scene().layers[0].children[1].name,'Second');
  assert.equal(edits.length,beforeManual,'manual revert is not reported as a new AI edit');
  assert.equal((await revert(first.editId)).ok,false,'an edit can only be reverted once');

  const again=await call('update_element',{id:'a',x:5});
  assert.equal(again.ok,true,JSON.stringify(again));
  assert.equal((await call('update_element',{id:'a',x:6})).ok,true);
  const overlap=await revert(again.editId);
  assert.equal(overlap.ok,false);
  assert.equal(overlap.code,'EDIT_CONFLICT');
  assert.match(overlap.error,/overlap/i);

  const late=await call('update_element',{id:'a',y:7});
  setScope(null);
  assert.deepEqual(await revert(late.editId),{ok:true},'manual revert still works after leaving the scope');
});

test('ungrouping a directly bound group requires allowUnbind, singly and in a batch',async t=>{
  const {call,scene,edits}=editor(t);
  const blocked=await call('ungroup_layers',{ids:['inner']});
  assert.equal(blocked.ok,false);
  assert.equal(blocked.code,'UNBIND_REQUIRED');
  assert.deepEqual(scene(),source);
  assert.equal(edits.length,0);

  const batch=await call('apply_operations',{baseRevision:10,operations:[
    {tool:'ungroup_layers',args:{ids:['inner']}}]});
  assert.equal(batch.code,'OPERATION_FAILED',JSON.stringify(batch));
  assert.equal(batch.index,0);
  assert.deepEqual(scene(),source);

  assert.equal((await call('ungroup_layers',{ids:['plain']})).ok,true,'unbound groups keep the normal API');

  const allowed=await call('ungroup_layers',{ids:['inner'],allowUnbind:true});
  assert.equal(allowed.ok,true,JSON.stringify(allowed));
  assert.equal(scene().spine,null);
  assert.equal(scene().layers[0].children.some(node=>node.id==='inner'),false);
});

test('without aiScope all existing writes stay available and tracked',async t=>{
  const {call,edits,scene}=editor(t,{scope:null});
  assert.equal((await call('update_layer',{id:'other',name:'Free'})).ok,true);
  assert.equal(edits.length,1);
  assert.deepEqual([...edits[0].changedIds],['other']);
  assert.equal((await call('add_elements',{elements:[{id:'free',type:'rectangle'}]})).ok,true);
  assert(edits.at(-1).changedIds.has('free'));
  assert.equal(scene().elements.some(element=>element.id==='free'),true);
});
