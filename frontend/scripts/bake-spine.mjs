// Offline Spine 4.2 geometry baking. The editor and exported game do not need the optional runtime.
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const [input, animation, output, nextAnimation, startText, mixText] = process.argv.slice(2);
if (!input || !animation || !output || (nextAnimation && mixText === undefined)) {
  throw new Error('node scripts/bake-spine.mjs input.json animation output.json [nextAnimation startSeconds mixSeconds]');
}
const doc = JSON.parse(await readFile(input, 'utf8'));
if (!/^4\.2(?:\.|$)/.test(doc.skeleton?.spine)) throw new Error('Baking requires Spine 4.2 JSON');
const sp = await import(process.env.SPINE_RUNTIME ? pathToFileURL(process.env.SPINE_RUNTIME).href : '@esotericsoftware/spine-core');
const loader = {
  newRegionAttachment: (_,name,path) => new sp.RegionAttachment(name,path),
  newMeshAttachment: (_,name,path) => new sp.MeshAttachment(name,path),
  newPathAttachment: (_,name) => new sp.PathAttachment(name),
  newBoundingBoxAttachment: (_,name) => new sp.BoundingBoxAttachment(name),
  newPointAttachment: (_,name) => new sp.PointAttachment(name),
  newClippingAttachment() { throw new Error('Clipping must be authored as a qx mask'); }
};
const data = new sp.SkeletonJson(loader).readSkeletonData(doc);
const skeleton = new sp.Skeleton(data);
const first = data.findAnimation(animation);
const next = nextAnimation && data.findAnimation(nextAnimation);
if (!first || (nextAnimation && !next)) throw new Error('Unknown animation');
const start = Number(startText), mix = Number(mixText);
if (next && (!Number.isFinite(start) || start<0 || start>first.duration || !Number.isFinite(mix) || mix<0)) throw new Error('Invalid transition time');
const duration = next ? start+Math.max(mix,next.duration) : first.duration;
const source = doc.animations[animation];
if (next && [source,doc.animations[nextAnimation]].some(a=>a.slots || a.drawOrder || a.events)) {
  throw new Error('Crossfade geometry clips separately from attachment, colour, draw-order and event timelines');
}
if (doc.skins?.some(skin=>Object.values(skin.attachments??{}).some(slot=>Object.values(slot).some(a=>a.sequence)))) throw new Error('Image sequences require qx attachment variants');

skeleton.updateWorldTransform(sp.Physics.pose);
const sources = skeleton.bones.map(b=>({name:b.data.name, matrix:()=>[b.a,b.c,b.b,b.d,b.worldX,b.worldY]}));
// A mesh triangle deforms affinely. Bind a qx group drawn inside its setup triangle to its generated bone.
// Triangles sharing vertices read the same world-vertex buffer for each pose.
const meshes = [];
for (const slot of skeleton.slots) {
  const attachment = slot.getAttachment();
  if (!(attachment instanceof sp.MeshAttachment)) continue;
  const vertices = new Float32Array(attachment.worldVerticesLength);
  const update = () => {
    if (slot.getAttachment()!==attachment) throw new Error(`Mesh attachment switching requires separate bakes: ${slot.data.name}`);
    attachment.computeWorldVertices(slot,0,vertices.length,vertices,0,2);
  };
  meshes.push(update); update();
  for (let i=0;i<attachment.triangles.length;i+=3) {
    const [a,b,c]=attachment.triangles.slice(i,i+3).map(v=>v*2);
    sources.push({name:`${slot.data.name}/tri${i/3}`,matrix:()=>[vertices[b]-vertices[a],vertices[b+1]-vertices[a+1],
      vertices[c]-vertices[a],vertices[c+1]-vertices[a+1],vertices[a],vertices[a+1]]});
  }
}
const root='__qx_bake_root__';
const names=new Set(sources.map(s=>s.name));
if (names.size!==sources.length || names.has(root)) throw new Error('Generated bone name collision');
if (duration>600 || sources.length>255 || sources.length*(Math.ceil(duration*60)+1)>140000) throw new Error('Reduce clip length or number of mesh triangles');
const degrees = rad=>rad*180/Math.PI;
const round = n=>Number(n.toFixed(7));
function decompose([a,b,c,d,x,y]) {
  const rotation=degrees(Math.atan2(b,a));
  return {x,y,rotation,scaleX:Math.hypot(a,b),scaleY:Math.hypot(c,d),shearY:degrees(Math.atan2(d,c))-rotation-90};
}
const setup=sources.map(s=>decompose(s.matrix()));
for (const [i,s] of sources.entries()) {
  const [a,b,c,d]=s.matrix();
  if (Math.abs(a*d-b*c)<1e-9) throw new Error(`Degenerate setup bone/triangle: ${s.name}`);
  if (!s.name.includes('/tri')) continue;
  console.error(s.name,'setup vertices (Spine X,Y)',[setup[i].x,setup[i].y,setup[i].x+a,setup[i].y+b,setup[i].x+c,setup[i].y+d].map(round));
}
const bones=Object.fromEntries(sources.map(s=>[s.name,{translate:[],rotate:[],scale:[],shear:[]}]));
const state=new sp.AnimationState(new sp.AnimationStateData(data));
state.setAnimation(0,animation,false);
const times=new Set([0,duration]);
if (next) times.add(start);
for (let i=1;i<duration*60;i++) times.add(i/60);
let previous=0;
for (const time of [...times].sort((a,b)=>a-b)) {
  const dt=time-previous; previous=time;
  state.update(dt); state.apply(skeleton);
  if (next && time===start) {state.setAnimation(0,nextAnimation,false).mixDuration=mix;state.apply(skeleton);}
  skeleton.update(dt); skeleton.updateWorldTransform(sp.Physics.update); meshes.forEach(update=>update());
  for (const [i,s] of sources.entries()) {
    const p=decompose(s.matrix()), rest=setup[i], track=bones[s.name];
    const key={time,curve:'stepped'};
    track.translate.push({...key,x:round(p.x-rest.x),y:round(p.y-rest.y)});
    track.rotate.push({...key,value:round(p.rotation-rest.rotation)});
    track.scale.push({...key,x:round(p.scaleX/rest.scaleX),y:round(p.scaleY/rest.scaleY)});
    track.shear.push({...key,x:0,y:round(p.shearY-rest.shearY)});
  }
}
const baked={bones};
for (const field of ['slots','drawOrder','events']) if (source[field]) baked[field]=source[field];
const result={skeleton:{spine:doc.skeleton.spine,fps:60},bones:[{name:root},...sources.map((s,i)=>({name:s.name,parent:root,...setup[i]}))],
  slots:doc.slots??[], events:doc.events??{},animations:{[next?`${animation}-${nextAnimation}`:animation]:baked}};
result.skins = (doc.skins??[]).map(skin=>({name:skin.name, attachments:Object.fromEntries(
  Object.entries(skin.attachments??{}).map(([slot,items])=>[slot,Object.fromEntries(Object.entries(items).filter(([,a])=>(a.type??'region')==='region'))]))}));
// Never overwrite the source or an earlier bake.
await writeFile(output,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
