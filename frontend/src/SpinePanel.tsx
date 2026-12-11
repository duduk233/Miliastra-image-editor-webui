import { useEffect, useRef, useState } from 'react';
import type { SceneDocument } from './App';
import { layerIndex, layersOf } from './sceneLayers';
import { importMotion, type Binding, type Skeleton, type SpineMotion } from './spineMotion';

type Props = { scene: SceneDocument; zh: boolean; apply: (motion: SpineMotion | null) => Promise<void>; close: () => void };

export default function SpinePanel({ scene, zh, apply, close }: Props) {
  const text = (cn: string, en: string) => zh ? cn : en;
  const groups = [...layerIndex(layersOf(scene)).values()].map(entry => entry.node).filter(node => node.kind === 'group');
  const [draft, setDraft] = useState(scene.spine ?? null);
  const [source, setSource] = useState(JSON.stringify(draft?.skeleton ?? {}, null, 2));
  const [sourceEdited, setSourceEdited] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState<'motion' | 'source' | 'guide'>(scene.spine ? 'motion' : 'guide');
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  function load(raw: string) {
    try {
      const input = JSON.parse(raw);
      const saved = input?.canvas ? importMotion(input, scene.canvas, new Set(groups.map(g => g.id))) : null;
      const skeleton: Skeleton = saved ? saved.skeleton : input;
      const animations = Object.keys(skeleton?.animations ?? {});
      if (!/^(3\.8|4\.2)(\.\d+)?$/.test(skeleton?.skeleton?.spine) || !Array.isArray(skeleton.bones) || !skeleton.bones.length || !animations.length ||
          (saved && !animations.includes(saved.animation)) ||
          !skeleton.bones.every(b => typeof b?.name === 'string') ||
          (skeleton.slots !== undefined && (!Array.isArray(skeleton.slots) || !skeleton.slots.every(s => typeof s?.name === 'string')))) {
        throw new Error(text('需要包含骨骼和动作的 Spine 3.8 或 4.2 JSON。', 'Expected Spine 3.8 or 4.2 JSON with bones and named animations.'));
      }
      if (saved) {
        setDraft(saved);
      } else {
        const bindings: Binding[] = [];
        for (const {id} of groups) {
          if (skeleton.slots?.some(s => s.name === id)) bindings.push({layerId:id, slot:id});
          else if (skeleton.bones.some(b => b.name === id)) bindings.push({layerId:id, bone:id});
        }
        setDraft({...draft, skeleton, animation: draft && animations.includes(draft.animation) ? draft.animation : animations[0],
          bindings: draft?.bindings ?? bindings});
      }
      setSource(saved ? JSON.stringify(skeleton, null, 2) : raw); setSourceEdited(false); setError(''); setPage('motion');
    } catch (e) { setSourceEdited(true); setError(String(e)); }
  }
  async function save(motion: SpineMotion | null) {
    setBusy(true);
    try { await apply(motion); close(); } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  function changeBinding(i: number, binding: Binding) {
    if (draft) setDraft({ ...draft, bindings: draft.bindings.map((b,j) => i===j ? binding : b) });
  }
  const available = groups.find(group => !draft?.bindings.some(binding => binding.layerId === group.id));
  const origin: [number, number] = draft?.origin ?? [scene.canvas.width/2, scene.canvas.height/2];
  const pages = {motion: text('动作与绑定','Motion & bindings'), source: text('骨骼文件','Skeleton file'), guide: text('使用指南','Guide')};
  return <dialog ref={dialog} className="spine-panel" aria-labelledby="spine-panel-title"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <header><div><h2 id="spine-panel-title">{text('图层动画','Layer animation')}</h2><p>{scene.meta.sourceName || text('当前画布','Current canvas')}</p></div>
      <button className="icon-btn spine-close" onClick={close} aria-label={text('关闭','Close')} disabled={busy}>×</button></header>
    <nav aria-label={text('动画设置','Animation settings')}>{(Object.keys(pages) as (keyof typeof pages)[]).map(key =>
      <button key={key} aria-pressed={page===key} onClick={()=>setPage(key)}>{pages[key]}</button>)}</nav>
    <div className="spine-body" key={page}>
    {page==='guide' && <div className="spine-help">
      <p>{text('先把要一起动的图元编成一组。飞船示例里，舱盖的玻璃和边框属于同一组。把这组绑到铰链骨骼上，一个旋转关键帧就能带动整扇盖子。', 'Group the pieces that move together. In the shuttle example, the glass and frame form one canopy group. Bind that group to the hinge bone and a rotation key moves the whole lid.')}</p>
      <a href="?demo=shuttle-hatch" target="_blank" rel="noreferrer">{text('在新标签页看飞船示例 ↗','Open the shuttle example in a new tab ↗')}</a>
      <h3>{text('让 AI 帮你改动作','Ask AI to edit an animation')}</h3>
      <p>{text('在能读取当前标签页 WebMCP 工具的 AI 客户端里，打开飞船示例后可以直接说：','With the shuttle open in an AI client that can access this tab’s WebMCP tools, try this request.')}</p>
      <blockquote>{text('把座舱盖从打开 42° 改成 55°，保持原来的开合时间和指示灯，在 1.5 秒暂停给我看。','Open the canopy to 55° instead of 42°. Keep the timing and indicator light, then show me the pose at 1.5 seconds.')}</blockquote>
      <p>{text('用普通聊天也可以：导出场景 JSON 发给 AI，说明想动哪一组、绕哪里转、什么时候到位。让它返回完整场景，再从左侧「导入」打开。','In a regular chat, attach the exported scene JSON. Describe the group, pivot and timing. Ask for the complete edited scene and open it from Import.')}</p>
      <details><summary>{text('图层和 Spine JSON 怎么对应？','How do layers map to Spine JSON?')}</summary>
        <p>{text('场景的 spine.skeleton 按 Spine 3.8 或 4.2 JSON 格式记录骨骼、槽位和关键帧。spine.bindings 是本编辑器的绑定表。例如下面这行让座舱盖组跟随铰链，layerId 取自当前场景图层组的 ID。','The scene stores Spine 3.8 or 4.2 bones, slots and keys in spine.skeleton. The editor’s spine.bindings connects them to your artwork. This entry makes the canopy group follow the hinge. Use the group ID from the current scene.')}</p>
        <code>{'{"layerId":"canopy","bone":"hinge"}'}</code>
        <p>{text('spine.origin 是骨架原点在静止画布上的像素坐标。示例把原点放在右侧铰链 [389,195]。AI 可以先读 get_editor_guide 和 get_layers，查到真实组 ID，再创建动画或改已有的键。','spine.origin places the skeleton origin in setup canvas pixels. The example puts it at the right-hand hinge [389,195]. An AI client can read get_editor_guide and get_layers to find the actual group ID before creating motion or editing existing keys.')}</p>
      </details>
    </div>}
    {page==='source' && <><label className="spine-file">{text('导入 Spine 或场景 JSON 中的动作','Import motion from Spine or scene JSON')} <input type="file" accept=".json,application/json" onChange={async e => {
      const file=e.target.files?.[0]; e.target.value=''; if (file) { try { load(await file.text()); } catch (err) { setError(String(err)); } }
    }}/></label>
    <div className="spine-source"><label htmlFor="motion-json">{text('骨骼 JSON','Skeleton JSON')}</label>
      <textarea id="motion-json" aria-label="Skeleton JSON" spellCheck={false} value={source} onChange={e => {setSource(e.target.value);setSourceEdited(true);}}/>
      <button className="btn btn-ghost" onClick={() => load(source)}>{text('读取文本','Load text')}</button>
    </div></>}
    {page==='motion' && !draft && <div className="spine-empty"><h3>{text('给图层添加第一个动作','Add the first animation')}</h3><p>{text('在飞船示例里试试舱盖开合，或载入自己的骨骼与关键帧。','Try the animated shuttle, or load your own skeleton and keys.')}</p><a href="?demo=shuttle-hatch" target="_blank" rel="noreferrer">{text('打开飞船示例 ↗','Open shuttle example ↗')}</a><button className="btn btn-ghost" onClick={()=>setPage('source')}>{pages.source}</button></div>}
    {page==='motion' && draft && <><div className="spine-settings"><label>{text('当前动作','Animation')} <select value={draft.animation} onChange={e=>setDraft({...draft,animation:e.target.value})}>
      {Object.keys(draft.skeleton.animations).map(a=><option key={a}>{a}</option>)}</select></label>
      <label className="spine-loop"><input type="checkbox" checked={draft.loop!==false} onChange={e=>setDraft({...draft,loop:e.target.checked})}/>{text('循环播放','Loop playback')}</label>
      <fieldset className="spine-origin"><legend>{text('骨架原点 · 画布像素','Skeleton origin · canvas pixels')}</legend>{(['X','Y'] as const).map((axis,i)=>{
        return <label key={axis}>{axis} <input type="number" aria-label={'Origin '+axis} value={origin[i]} onChange={e=>{
          const next: [number,number]=[...origin]; next[i]=Number(e.target.value); setDraft({...draft,origin:next}); }}/></label>;
      })}</fieldset></div>
      <div className="spine-section-title"><h3>{text('图层组绑定','Layer group bindings')}</h3>
        <button className="btn btn-ghost" disabled={!available || !draft.skeleton.bones.length} onClick={()=>available && setDraft({...draft,bindings:[...draft.bindings,{layerId:available.id,bone:draft.skeleton.bones[0].name}]})}>{text('+ 添加绑定','+ Add binding')}</button></div>
      <div className="spine-bindings">{draft.bindings.map((b,i)=><div className="spine-binding" key={i}>
        <label>{text('图层组','Layer group')}<select aria-label="Layer group" value={b.layerId} onChange={e=>changeBinding(i,{...b,layerId:e.target.value})}>
          {groups.map(g=><option key={g.id} value={g.id}>{g.name} · {g.id}</option>)}</select></label>
        <label>{text('骨骼或槽位','Bone or slot')}<select aria-label="Bone or slot" value={b.slot!==undefined?'s:'+b.slot:'b:'+b.bone} onChange={e=>{
          const v=e.target.value; changeBinding(i,{layerId:b.layerId,...(v.startsWith('s:')?{slot:v.slice(2)}:{bone:v.slice(2)})}); }}>
          {draft.skeleton.bones.map(bone=><option key={'b:'+bone.name} value={'b:'+bone.name}>{text('骨骼','Bone')} · {bone.name}</option>)}
          {draft.skeleton.slots?.map(slot=><option key={'s:'+slot.name} value={'s:'+slot.name}>{text('槽位','Slot')} · {slot.name}</option>)}</select></label>
        <button className="icon-btn spine-unbind" aria-label={text('删除绑定','Remove binding')} onClick={()=>setDraft({...draft,bindings:draft.bindings.filter((_,j)=>j!==i)})}>×</button>
        {b.slot!==undefined && <><label>{text('附件','Attachment')}<input aria-label="Attachment" value={b.attachment??''} onChange={e=>changeBinding(i,{...b,attachment:e.target.value||undefined})}/></label>
          <label>{text('透明通道','Alpha target')}<select aria-label="Slot alpha target" value={b.alphaTarget??'opacity'} onChange={e=>changeBinding(i,{...b,alphaTarget:e.target.value as Binding['alphaTarget']})}>
          <option value="opacity">{text('透明度','Opacity')}</option><option value="fillAmount">{text('填充量','Progress fill')}</option></select></label></>}</div>)}</div>
      {!groups.length && <p>{text('请先在图层面板将图元编组，再绑定到骨骼。','Group your artwork in Layers before binding a bone.')}</p>}
    </>}
    </div>
    {error && <p role="alert">{error}</p>}
    <footer>{scene.spine && <button className="btn btn-ghost spine-remove" disabled={busy} onClick={()=>void save(null)}>{text('移除动画','Remove animation')}</button>}
      <button className="btn btn-primary" disabled={busy||sourceEdited||!draft||!draft.bindings.length} onClick={()=>draft && void save(draft)}>{text('应用并预览','Apply and preview')}</button></footer>
  </dialog>;
}
