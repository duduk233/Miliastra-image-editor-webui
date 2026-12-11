import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDownToLine, ArrowUpToLine, ArrowUp, ArrowDown, ArrowLeft, Blend, ChevronRight, ClipboardPaste,
  Copy, CopyPlus, Eye, EyeOff, FolderInput, FolderOutput, Group, Layers, Lock, LockOpen, MousePointer2,
  Pencil, Scan, SlidersHorizontal, Sparkles, Trash2, Ungroup, type LucideIcon } from 'lucide-react';
import type { SceneElement } from './App';
import { useI18n } from './i18n';
import { layerInScope, type LayerFlag, type layerSelection } from './layerInteraction';
import type { LayerEntry } from './sceneLayers';

export type LayerMenuAt = { x:number; y:number; targetId:string; hits?:SceneElement[] };
type Page = 'main' | 'pick' | 'quick' | 'order' | 'move';
type Props = {
  at:LayerMenuAt; index:Map<string, LayerEntry>; selection:ReturnType<typeof layerSelection>;
  aiScope:string|null; canPaste:boolean; children?:ReactNode;
  close():void; hover(id:string|null):void; pick(id:string):void; rename():void; reveal():void;
  copy():void; paste():void; duplicate():void; remove():void; group():void; ungroup():void;
  enter():void; scope():void; toggle(flag:LayerFlag):void;
  reorder(direction:'top'|'up'|'down'|'bottom'):void; move(parent:string|null):void;
};

export function LayerMenu({at,index,selection,aiScope,canPaste,children,close,hover,pick,rename,reveal,
  copy,paste,duplicate,remove,group,ungroup,enter,scope,toggle,reorder,move}:Props) {
  const {lang,t}=useI18n();
  const text=(zh:string,en:string)=>lang==='zh'?zh:en;
  const [page,setPage]=useState<Page>('main');
  const ref=useRef<HTMLDialogElement>(null);
  const {roots,canGroup,canUngroup,visible,locked,sharedParent}=selection;
  const single=roots.length===1;
  const groupTarget=single && canUngroup;
  const entry=index.get(at.targetId);
  const hits=at.hits ?? [];
  const groups=[...index.values()].filter(({node})=>node.kind==='group' &&
    !roots.some(id=>layerInScope(index,node.id,id)) && node.id!==sharedParent);
  const titles={main:t('groups.actions'),pick:text('选择图层','Select layer'),quick:t('quick.edit'),
    order:text('调整层级','Arrange'),move:text('移至组','Move to group')};

  useLayoutEffect(()=>{
    const menu=ref.current!;
    menu.showModal();
    return ()=>menu.close();
  },[]);
  useLayoutEffect(()=>{
    const menu=ref.current!;
    const position=()=>{
      menu.style.left=`${Math.max(8,Math.min(at.x,window.innerWidth-menu.offsetWidth-8))}px`;
      menu.style.top=`${Math.max(8,Math.min(at.y,window.innerHeight-menu.offsetHeight-8))}px`;
    };
    position();
    menu.scrollTop=0;
    menu.focus({preventScroll:true});
    window.addEventListener('resize',position);
    return ()=>window.removeEventListener('resize',position);
  },[page,at]);

  function command(Icon:LucideIcon,label:string,run:(()=>void)|Page,disabled=false,danger=false) {
    return <button type="button" className={`layer-command${danger?' destructive':''}`} disabled={disabled}
      onClick={()=>{hover(null); if(typeof run==='string')setPage(run);else {close();run();}}}>
      <Icon size={15}/><span>{label}</span>{typeof run==='string' && <ChevronRight size={13}/>}
    </button>;
  }
  function back(){hover(null);setPage('main');}
  return <dialog ref={ref} className="layer-menu" aria-label={titles[page]} tabIndex={-1}
    onCancel={event=>{event.preventDefault();if(page==='main')close();else back();}}
    onClick={event=>{event.stopPropagation();if(event.target===event.currentTarget){
      const r=event.currentTarget.getBoundingClientRect();
      if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)close();
    }}}
    onContextMenu={event=>event.preventDefault()}
    onKeyDown={event=>{
      if(page==='quick')return;
      if(event.key==='ArrowLeft' && page!=='main'){event.preventDefault();back();return;}
      if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
      event.preventDefault();
      const rows=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
      const i=rows.indexOf(document.activeElement as HTMLButtonElement);
      const next=event.key==='Home'?0:event.key==='End'?rows.length-1:event.key==='ArrowDown'?i+1:i===-1?-1:i-1;
      rows[(next+rows.length)%rows.length]?.focus();
    }}>
    {page!=='main' && <><button className="layer-command layer-back" onClick={back}><ArrowLeft size={15}/>{titles[page]}</button><hr/></>}
    {page==='main' && <>
      {(hits.length>1 || (hits.length===1 && hits[0].id!==at.targetId)) && command(MousePointer2,`${titles.pick} · ${hits.length}`,'pick')}
      {children && command(SlidersHorizontal,titles.quick,'quick')}
      {groupTarget && command(Scan,t('groups.enter'),enter)}
      {single && command(Pencil,t('groups.rename'),rename)}
      {command(Layers,text('在图层中定位','Reveal in Layers'),reveal)}
      <hr/>
      {command(Copy,t('selection.copy'),copy)}
      {command(ClipboardPaste,t('groups.shortcut.paste'),paste,!canPaste)}
      {command(CopyPlus,t('selection.duplicate'),duplicate)}
      <hr/>
      {command(Group,t('groups.group'),group,!canGroup)}
      {canUngroup && command(Ungroup,t('groups.ungroup'),ungroup)}
      {command(Blend,titles.order,'order')}
      {!!groups.length && command(FolderInput,titles.move,'move')}
      {sharedParent && command(FolderOutput,text('移出当前组','Move out of group'),()=>move(index.get(sharedParent)?.parentId??null))}
      {!sharedParent && roots.some(id=>index.get(id)?.parentId) && command(FolderOutput,t('groups.root'),()=>move(null))}
      <hr/>
      {command(visible?EyeOff:Eye,t(visible?'groups.hide':'groups.show'),()=>toggle('visible'))}
      {command(locked?LockOpen:Lock,t(locked?'groups.unlock':'groups.lock'),()=>toggle('locked'))}
      {groupTarget && entry && command(Sparkles,aiScope===at.targetId?text('解除 AI 范围','Clear AI scope'):text('仅允许 AI 编辑此组','Limit AI to this group'),scope)}
      {command(Trash2,t('selection.delete'),remove,false,true)}
    </>}
    {page==='order' && <>
      {command(ArrowUpToLine,t('selection.top'),()=>reorder('top'))}
      {command(ArrowUp,t('selection.up'),()=>reorder('up'))}
      {command(ArrowDown,t('selection.down'),()=>reorder('down'))}
      {command(ArrowDownToLine,t('selection.bottom'),()=>reorder('bottom'))}
    </>}
    {page==='move' && groups.map(({node})=>node.kind==='group' && <div key={node.id}
      onMouseEnter={()=>hover(node.id)} onMouseLeave={()=>hover(null)} onFocus={()=>hover(node.id)} onBlur={()=>hover(null)}>
      {command(FolderInput,node.name,()=>move(node.id))}
    </div>)}
    {page==='pick' && hits.map(e=><button className="layer-command" key={e.id} aria-pressed={roots.includes(e.id)}
      onMouseEnter={()=>hover(e.id)} onMouseLeave={()=>hover(null)} onFocus={()=>hover(e.id)} onBlur={()=>hover(null)}
      onClick={()=>{close();pick(e.id);}}>
      <i style={{background:e.color}}/><span>{e.name || t(`shape.${e.type}`)}</span><small>#{e.zIndex+1}</small>
    </button>)}
    {page==='quick' && <div className="layer-quick">{children}</div>}
  </dialog>;
}
