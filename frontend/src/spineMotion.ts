import type { CSSProperties } from 'react';
import type { SceneDocument, SceneElement } from './App';
import type { LayerNode } from './sceneLayers';

export type Binding = { layerId: string; bone?: string; slot?: string; attachment?: string; offset?: [number,number]; alphaTarget?: 'opacity' | 'fillAmount' };
export type Skeleton = { skeleton: { spine: string }; bones: { name: string }[];
  slots?: { name: string; attachment?: string }[]; animations: Record<string, unknown> };
export type SpineMotion = { skeleton: Skeleton; animation: string; bindings: Binding[];
  origin?: [number, number]; scale?: number; loop?: boolean };

export function scaleMotion(motion: SpineMotion, canvas: SceneDocument['canvas'], factor: number): SpineMotion {
  const scale = ([x,y]: [number,number]): [number,number] => [x*factor,y*factor];
  return {...motion, scale:(motion.scale??1)*factor,
    origin:scale(motion.origin ?? [canvas.width/2,canvas.height/2]),
    bindings:motion.bindings.map(b=>b.offset ? {...b,offset:scale(b.offset)} : b)};
}

/** Only the motion crosses the import boundary. The new artwork owns the layer IDs. */
export function importMotion(source: Pick<SceneDocument, 'canvas' | 'spine'>, canvas: SceneDocument['canvas'], groupIds: Set<string>) {
  if (source.canvas?.width !== canvas.width || source.canvas.height !== canvas.height) {
    throw new Error('画布尺寸不一致 / Canvas dimensions must match');
  }
  const motion = source.spine;
  if (!motion || !Array.isArray(motion.bindings) || !motion.bindings.length) {
    throw new Error('场景缺少动作绑定 / Missing motion bindings');
  }
  const bound = new Set<string>();
  for (const {layerId} of motion.bindings) {
    if (!groupIds.has(layerId)) throw new Error(`找不到图层组 / Missing group: ${layerId}`);
    if (bound.has(layerId)) throw new Error(`重复绑定 / Duplicate binding: ${layerId}`);
    bound.add(layerId);
  }
  return motion;
}

// Canvas-centred Y-up affine matrix, RGBA multipliers, attachment visibility, slot order.
export type Pose = [number, number, number, number, number, number, number, number, number, number, boolean, number];
export type Clip = { ids: string[]; fills: Record<string,string[]>; duration: number; loop: boolean; events: [number,string,number,number,string][];
  frames: [number, Pose[], Pose[]?][] };

type Key = Record<string, unknown> & {time?: number};
export type KeyEdit = {time:number; op?:'patch'|'insert'; key:Key} | {time:number; op:'delete'; key?:never};
export function replaceSpineKeys(motion: SpineMotion, target: 'bones' | 'slots', name: string, property: string, edits: KeyEdit[]) {
  const next = structuredClone(motion);
  const animation = next.skeleton.animations[next.animation] as Record<string, Record<string, Record<string, Key[]>>>;
  const lanes = animation?.[target];
  if (!lanes || !Object.prototype.hasOwnProperty.call(lanes,name) || !Object.prototype.hasOwnProperty.call(lanes[name],property)) throw new Error('Missing Spine track');
  const keys = lanes[name][property];
  if (!Array.isArray(keys) || !Array.isArray(edits) || !edits.length) throw new Error('Expected an existing track and key edits');
  const changed = new Set<number>();
  for (const edit of edits) {
    if (!Number.isFinite(edit.time) || edit.time < 0 || changed.has(edit.time)) throw new Error(`Invalid or duplicate time: ${edit.time}`);
    changed.add(edit.time);
    const i = keys.findIndex(k => (k.time ?? 0) === edit.time);
    if (edit.op === 'delete') {
      if (i < 0 || edit.key !== undefined) throw new Error(`Invalid deletion at ${edit.time}`);
      keys.splice(i,1);
      continue;
    }
    if (!edit.key || typeof edit.key !== 'object' || Array.isArray(edit.key)) throw new Error(`Invalid key at ${edit.time}`);
    if ('time' in edit.key && edit.key.time!==edit.time) throw new Error('Use the original key time');
    if (edit.op === 'insert' && i < 0) keys.push({...edit.key,time:edit.time});
    else if ((edit.op === undefined || edit.op === 'patch') && i >= 0) keys[i] = {...keys[i], ...edit.key};
    else throw new Error(`Invalid ${edit.op ?? 'patch'} at ${edit.time}`);
  }
  if (!keys.length) throw new Error('Cannot remove the last key of a track');
  keys.sort((a,b)=>(a.time??0)-(b.time??0));
  return next;
}

export async function compileSpine(scene: SceneDocument, spine: SpineMotion, signal?: AbortSignal): Promise<Clip> {
  const response = await fetch('/api/spine/preview', { method: 'POST', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scene: { canvas: scene.canvas,
      elements: spine.bindings?.some(b=>b.alphaTarget==='fillAmount') ? scene.elements.filter(e=>e.luaMask) : [], layers: scene.layers, spine } }) });
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail));
  return data;
}

export function sampleSpine(clip: Clip, time: number) {
  let low = 0, high = clip.frames.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (clip.frames[mid][0] <= time) low = mid; else high = mid - 1;
  }
  const [start, rows] = clip.frames[low];
  const next = clip.frames[low + 1];
  if (!next || time <= start) return rows;
  const fraction = (time - start) / (next[0] - start);
  const right = next[2] ?? next[1];
  return rows.map((row, i) => {
    const result: Pose = [...row];
    for (let k = 0; k < 10; k++) result[k] = Number(row[k]) + fraction * (Number(right[i][k]) - Number(row[k]));
    return result;
  });
}

export function inspectPoses(clip: Clip, times: number[]) {
  if (!Array.isArray(times) || !times.length || times.length>64 || times.some(t=>!Number.isFinite(t)||t<0||t>clip.duration)) {
    throw new Error(`Expected 1–64 times in [0, ${clip.duration}] seconds`);
  }
  return {duration:clip.duration,ids:clip.ids,samples:times.map(time=>({time,poses:sampleSpine(clip,time)}))};
}

export function poseLayers(layers: LayerNode[], ids: string[], poses: Pose[]) {
  const indices = new Map(ids.map((id, i) => [id, i]));
  const leaves = new Map<string, { z: number; index?: number }>();
  function visit(nodes: LayerNode[], inherited?: number) {
    const ranked = nodes.filter(n => (poses[indices.get(n.id) ?? -1]?.[11] ?? -1) >= 0)
      .sort((a,b) => poses[indices.get(a.id)!][11] - poses[indices.get(b.id)!][11] || indices.get(a.id)! - indices.get(b.id)!);
    let rank = 0;
    for (const original of nodes) {
      const index = indices.get(original.id);
      const node = index !== undefined && poses[index][11] >= 0 ? ranked[rank++] : original;
      const owner = indices.get(node.id) ?? inherited;
      if (node.kind === 'group') visit(node.children, owner);
      else leaves.set(node.id, { z: leaves.size, index: owner });
    }
  }
  visit(layers);
  return leaves;
}

export function poseStyle(element: SceneElement, width: number, height: number,
  leaf: { z: number; index?: number } | undefined, poses: Pose[]): CSSProperties {
  if (!leaf) return {};
  if (leaf.index === undefined) return { zIndex: leaf.z };
  const [a,b,c,d,tx,ty,r,g,blue,alpha,visible] = poses[leaf.index];
  const x = element.x-width/2, y = height/2-element.y;
  return { left: width/2 + a*x+c*y+tx, top: height/2-(b*x+d*y+ty), zIndex: leaf.z,
    transform: `translate(-50%, -50%) matrix(${a},${-b},${-c},${d},0,0)`,
    opacity: alpha, display: visible ? undefined : 'none',
    filter: r===1 && g===1 && blue===1 ? undefined : `url(#spine-tint-${leaf.index})` };
}
