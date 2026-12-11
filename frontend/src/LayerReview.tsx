import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Columns2, Diamond, ListFilter, Sparkles, Undo2, X } from 'lucide-react';
import type { SceneDocument } from './App';
import { useI18n } from './i18n';
import type { AiEditChange, RevertLayerEdit } from './webmcp';
import { sameValue } from './sameValue';

export function LayerDialog({title,onClose,children}:{title:string;onClose:()=>void;children:ReactNode}) {
  const ref=useRef<HTMLDialogElement>(null);
  const {lang}=useI18n();
  useEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  return <dialog ref={ref} className="layer-dialog" aria-label={title}
    onCancel={event=>{event.preventDefault();onClose();}}>
    <header><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label={lang==='zh'?'关闭':'Close'}><X size={16}/></button></header>
    {children}
  </dialog>;
}

function Snapshot({scene,label}:{scene:SceneDocument;label:string}) {
  const [frame,setFrame]=useState<{src?:string;note?:string}>({});
  useEffect(()=>{
    let active=true;
    import('./renderPreview').then(({renderPreview})=>renderPreview(scene,{maxSize:640,format:'png',quality:.92})).then(result=>{
      if(active)setFrame({src:result.dataUrl,note:result.warnings?.join('\n')});
    }).catch(error=>{if(active)setFrame({note:String(error)});});
    return ()=>{active=false;};
  },[scene]);
  return <figure><figcaption>{label}{frame.note && <span title={frame.note}> *</span>}</figcaption>
    <div>{frame.src?<img src={frame.src} alt={label}/>:<span>{frame.note || '…'}</span>}</div>
  </figure>;
}

export function LayerReview({edit,showChanges,revert,dismiss}:{
  edit:AiEditChange;showChanges:()=>void;revert:RevertLayerEdit;dismiss:()=>void;
}) {
  const {lang}=useI18n(),zh=lang==='zh';
  const [open,setOpen]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const n=edit.changedIds.size-edit.removed;
  const title=zh?'最近一次 AI 修改':'Last AI edit';
  const filter=zh?'只看改动图层':'Filter edited layers';
  const close=zh?'清除改动标记':'Dismiss change markers';
  async function undo(){
    setBusy(true);
    setError('');
    try {
      const result=await revert(edit.editId);
      if(result.ok)setOpen(false);
      else if(result.code==='EDIT_CONFLICT')setError(zh?'这些内容后来又被修改过。已保留当前版本，未撤回。':'These layers have newer edits. Your current version was kept.');
      else if(result.code==='UNKNOWN_EDIT')setError(zh?'这条修改记录已过期或已撤回。':'This edit has expired or was already reverted.');
      else if(result.code==='EDITOR_BUSY')setError(zh?'编辑器正忙，请稍后再试。':'The editor is busy. Try again shortly.');
      else if(result.code==='REVISION_CONFLICT' || result.code==='SCOPE_CONFLICT')setError(zh?'画布或编辑范围已变化，请重新查看。':'The canvas or scope changed. Review the edit again.');
      else setError(result.error || (zh?'撤回失败':'Revert failed'));
    } catch(e){setError(String(e));} finally {setBusy(false);}
  }
  return <>
    <div className="ai-layer-strip">
      <button onClick={()=>setOpen(true)} title={title} aria-label={title}><Sparkles size={13}/><span>{zh?'AI 修改':'AI edit'}{n?` · ${n}`:''}{edit.removed?`  −${edit.removed}`:''}</span><Columns2 size={13}/></button>
      {n>0 && <button title={filter} aria-label={filter} onClick={showChanges}><ListFilter size={14}/></button>}
      <button title={close} aria-label={close} onClick={dismiss}><X size={14}/></button>
    </div>
    {open && <LayerDialog title={title} onClose={()=>setOpen(false)}>
      <div className="layer-comparison">
        <Snapshot key="before" scene={edit.before} label={zh?'修改前':'Before'}/>
        <Snapshot key="after" scene={edit.after} label={zh?'修改后':'After'}/>
      </div>
      <p>{zh?`新增或修改 ${n} 层，移除 ${edit.removed} 层`:`${n} added or modified, ${edit.removed} removed`}
        {!sameValue(edit.after.spine,edit.before.spine) && <span> · {zh?'动画':'Animation'}</span>}</p>
      {error && <p role="alert">{error}</p>}
      <footer>
        {n>0 && <button className="btn btn-ghost" onClick={()=>{setOpen(false);showChanges();}}><ListFilter size={14}/>{filter}</button>}
        <button className="btn btn-primary" onClick={undo} disabled={busy}><Undo2 size={14}/>{zh?'撤回这次修改':'Revert this edit'}</button>
      </footer>
    </LayerDialog>}
  </>;
}

export function AiScopeStrip({name,clear,reveal}:{name:string|null;clear:()=>void;reveal:()=>void}) {
  const zh=useI18n().lang==='zh';
  const label=name?(zh?`AI 仅编辑：${name}`:`AI only: ${name}`):(zh?'范围已移除，AI 暂停':'Scope missing, AI paused');
  const end=zh?'解除 AI 范围':'Clear AI scope';
  return <div className="ai-layer-strip is-scope">
    <button onClick={reveal} title={label} disabled={!name}><Diamond size={13}/><span>{label}</span>{name && <ArrowUpRight size={13}/>}</button>
    <button onClick={clear} title={end} aria-label={end}><X size={14}/></button>
  </div>;
}
