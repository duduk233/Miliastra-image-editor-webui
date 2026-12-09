import type { CSSProperties } from 'react';
import type { SceneDocument, SceneElement } from './App';
import type { LayerNode } from './sceneLayers';

export type Binding = { layerId: string; bone?: string; slot?: string; attachment?: string; offset?: [number,number]; alphaTarget?: 'opacity' | 'fillAmount' };
export type Skeleton = { skeleton: { spine: string }; bones: { name: string }[];
  slots?: { name: string; attachment?: string }[]; animations: Record<string, unknown> };
export type SpineMotion = { skeleton: Skeleton; animation: string; bindings: Binding[];
  origin?: [number, number]; scale?: number; loop?: boolean };
// Canvas-centred Y-up affine matrix, RGBA multipliers, attachment visibility, slot order.
export type Pose = [number, number, number, number, number, number, number, number, number, number, boolean, number];
export type Clip = { ids: string[]; fills: Record<string,string[]>; duration: number; loop: boolean; events: [number,string,number,number,string][];
  frames: [number, Pose[], Pose[]?][] };

export type KeyEdit = { time: number; key: Record<string, unknown> };
export function replaceSpineKeys(motion: SpineMotion, target: 'bones' | 'slots', name: string, property: string, edits: KeyEdit[]) {
  const next = structuredClone(motion);
  const animation = next.skeleton.animations[next.animation] as Record<string, Record<string, Record<string, KeyEdit['key'][]>>>;
  const lanes = animation?.[target];
  if (!lanes || !Object.prototype.hasOwnProperty.call(lanes,name) || !Object.prototype.hasOwnProperty.call(lanes[name],property)) throw new Error('Missing Spine track');
  const keys = lanes[name][property];
  if (!Array.isArray(keys) || !Array.isArray(edits) || !edits.length) throw new Error('Expected an existing track and key edits');
  for (const edit of edits) {
    const i = keys.findIndex(k => (k.time ?? 0) === edit.time);
    if (i < 0 || !edit.key || typeof edit.key !== 'object' || Array.isArray(edit.key)) throw new Error(`Invalid key at ${edit.time}`);
    if ('time' in edit.key && edit.key.time!==edit.time) throw new Error('Use the original key time');
    keys[i] = {...keys[i], ...edit.key};
  }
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
