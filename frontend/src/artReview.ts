import type { SceneDocument } from './App';
import { intersectsSelection, selectionBounds, selectionRect } from './editorSelection';
import { layerIndex, layersOf } from './sceneLayers';
import { diffScene } from './layerAi';
import { sameValue } from './sameValue';

export const intents = ['comment', 'move', 'resize', 'align', 'color', 'add', 'delete', 'protect'] as const;
export const states = ['pending', 'changed', 'confirmed', 'rework'] as const;
export type Point = { x: number; y: number };
export type Mark = { type: 'point' | 'box' | 'arrow'; from: Point; to: Point };
export type Note = Mark & {
  id: string;
  author: 'user' | 'ai';
  intent: (typeof intents)[number];
  status: (typeof states)[number];
  targetIds: string[];
  referenceId?: string;
  color?: string;
  text: string;
  reply: string;
  previousReply?: boolean;
};
export type Review = { revision: number; notes: Note[]; baseline?: SceneDocument; dirty: boolean };
export const noteLimit = 100;
type Args = Record<string, unknown>;

// Use the editor's projected control rectangles, including locked layers. A
// parent is an alternative target, never an implicit expansion of a point hit.
export function hits(scene: SceneDocument, mark: Mark) {
  const index = layerIndex(layersOf(scene));
  const rect = selectionRect(mark.from, mark.type === 'box' ? mark.to : mark.from);
  const overlapping = scene.elements
    .filter(
      (e) =>
        index.get(e.id)?.visible && !(e.type === 'textbox' && e.textBox?.visible === false) && intersectsSelection(e, rect)
    )
    .sort((a, b) => b.zIndex - a.zIndex);
  const ids = overlapping.map((e) => e.id);
  const inside =
    mark.type !== 'box'
      ? []
      : overlapping
          .filter((e) => {
            const b = selectionBounds([e])!;
            return (
              b.x >= rect.x - 1e-8 &&
              b.y >= rect.y - 1e-8 &&
              b.x + b.width <= rect.x + rect.width + 1e-8 &&
              b.y + b.height <= rect.y + rect.height + 1e-8
            );
          })
          .map((e) => e.id);
  const groups = new Set<string>();
  for (const id of ids) {
    let parent = index.get(id)?.parentId;
    while (parent) {
      groups.add(parent);
      parent = index.get(parent)?.parentId;
    }
  }
  return { ids, inside, groups: [...groups] };
}

export function createNote(scene: SceneDocument, mark: Mark): Note {
  const { ids, inside } = hits(scene, mark);
  return {
    ...mark,
    id: crypto.randomUUID(),
    author: 'user',
    status: 'pending',
    text: '',
    reply: '',
    intent: mark.type === 'arrow' ? 'move' : 'comment',
    targetIds: mark.type === 'box' ? inside : ids.slice(0, 1),
  };
}

export function editNote(note: Note, patch: Partial<Note>): Note {
  const status = patch.status ?? (note.status === 'rework' ? 'rework' : 'pending');
  const stale = note.reply && (status === 'pending' || status === 'rework');
  return { ...note, ...patch, status, ...(stale ? { previousReply: true } : {}) };
}

export function protectedLayers(notes: Note[]) {
  return [...new Set(notes.filter((n) => n.intent === 'protect').flatMap((n) => n.targetIds))];
}

/** Check the resulting scene, including plans made before protection was added. */
export function breaksProtection(before: SceneDocument, after: SceneDocument, ids: string[]) {
  if (!ids.length || before === after) return false;
  const { changedIds } = diffScene(before, after);
  const index = layerIndex(layersOf(before));
  const guarded = new Set(ids);
  // layerIndex visits parents first. Expand subtrees before adding ancestors,
  // so protecting a leaf does not also protect its siblings.
  for (const [id, { parentId }] of index) if (parentId && guarded.has(parentId)) guarded.add(id);
  for (const id of ids) {
    let parent = index.get(id)?.parentId;
    while (parent) {
      guarded.add(parent);
      parent = index.get(parent)?.parentId;
    }
  }
  for (const id of guarded) if (changedIds.has(id)) return true;
  // A newly inserted child does not appear in the old index or diff its parent.
  const next = layerIndex(layersOf(after));
  return ids.some((id) => !sameValue(index.get(id)?.node, next.get(id)?.node));
}

export function outsideCanvas({ width, height }: SceneDocument['canvas'], mark: Mark) {
  return [mark.from, mark.to].some((p) => p.x > width || p.y > height);
}

export function describeNotes(scene: SceneDocument, notes: Note[]) {
  const index = layerIndex(layersOf(scene));
  return notes.map((n, i) => ({
    ...n,
    number: i + 1,
    ...(outsideCanvas(scene.canvas, n) ? { outsideCanvas: true } : {}),
    missingIds: [...n.targetIds, ...(n.referenceId ? [n.referenceId] : [])].filter((id) => !index.has(id)),
    ...(n.type === 'box' ? { rect: selectionRect(n.from, n.to) } : {}),
    ...(n.type === 'arrow' ? { delta: { dx: n.to.x - n.from.x, dy: n.to.y - n.from.y } } : {}),
  }));
}

const text = (value: unknown) => {
  if (typeof value !== 'string' || value.length > 2000) throw new Error('Expected text of up to 2000 characters');
  return value;
};
function parseNote(scene: SceneDocument, a: Args, restore = false): Note {
  const index = restore ? null : layerIndex(layersOf(scene));
  function point(raw: unknown) {
    const p = raw as Point;
    // A canvas can shrink after a note was placed. Keep its original pixel
    // coordinates on re-import; newly submitted points must still fit.
    const { width, height } = scene.canvas;
    if (
      !Number.isFinite(p?.x) ||
      !Number.isFinite(p?.y) ||
      p.x < 0 ||
      p.y < 0 ||
      p.x > (restore ? Number.MAX_SAFE_INTEGER : width) ||
      p.y > (restore ? Number.MAX_SAFE_INTEGER : height)
    )
      throw new Error('Expected an on-canvas point');
    return { x: p.x, y: p.y };
  }
  const type = a.type,
    from = point(a.from),
    intent = (a.intent ?? 'comment') as Note['intent'];
  if (type !== 'point' && type !== 'arrow' && type !== 'box') throw new Error('Unknown mark type');
  if (!intents.includes(intent) || (!restore && intent === 'protect'))
    throw new Error('Invalid intent; only users can protect layers');
  const targetIds = a.targetIds ?? [];
  if (!Array.isArray(targetIds) || targetIds.some((id) => typeof id !== 'string' || !id || (index && !index.has(id))))
    throw new Error('Unknown target layer');
  const { referenceId, color } = a;
  if (referenceId !== undefined && (typeof referenceId !== 'string' || !referenceId || (index && !index.has(referenceId))))
    throw new Error('Unknown reference layer');
  if (color !== undefined && (typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color)))
    throw new Error('Expected #RRGGBB');
  const status = (restore ? a.status : 'pending') as Note['status'];
  if (!states.includes(status)) throw new Error('Invalid note status');
  return {
    id: crypto.randomUUID(),
    author: restore && a.author === 'user' ? 'user' : 'ai',
    status,
    intent,
    type,
    from,
    to: type === 'point' ? from : point(a.to),
    targetIds: [...new Set<string>(targetIds)],
    ...(referenceId ? { referenceId } : {}),
    ...(color ? { color } : {}),
    ...(restore && a.previousReply === true ? { previousReply: true } : {}),
    text: text(a.text),
    reply: restore ? text(a.reply) : '',
  };
}

export function restoreNotes(scene: SceneDocument, source: string) {
  const data = JSON.parse(source);
  if (
    data?.format !== 'art-review-v1' ||
    data.width !== scene.canvas.width ||
    data.height !== scene.canvas.height ||
    !Array.isArray(data.notes) ||
    data.notes.length > noteLimit
  )
    throw new Error('Invalid review or canvas size mismatch');
  return data.notes.map((n: Args) => parseNote(scene, n, true)) as Note[];
}

export function createReviewStore() {
  let value: Review = { revision: 0, notes: [], dirty: false };
  const listeners = new Set<() => void>();
  function save(notes: Note[], scene?: SceneDocument, imported = false) {
    if (notes.length > noteLimit) throw new Error('Review is full');
    value = {
      revision: value.revision + 1,
      notes,
      dirty: !!notes.length && !imported,
      baseline: notes.length ? (imported ? scene : (value.baseline ?? scene)) : undefined,
    };
    listeners.forEach((fn) => fn());
  }
  function downloaded(revision: number) {
    if (revision !== value.revision || !value.dirty) return;
    value = { ...value, dirty: false };
    listeners.forEach((fn) => fn());
  }
  function read(scene: SceneDocument) {
    return {
      ok: true,
      reviewRevision: value.revision,
      coordinates: 'canvas px, top-left origin, +y down, setup pose',
      protectedIds: protectedLayers(value.notes),
      notes: describeNotes(scene, value.notes),
    };
  }
  function update(scene: SceneDocument, args: Args) {
    if (args.reviewRevision !== value.revision)
      return { ok: false, code: 'REVIEW_CONFLICT', error: 'Read get_annotations again', reviewRevision: value.revision };
    if (args.action === 'add') {
      if (!args.note || args.id !== undefined || args.reply !== undefined || args.status !== undefined)
        throw new Error('Pass only note to add');
      save([...value.notes, parseNote(scene, args.note as Args)], scene);
    } else {
      const note = value.notes.find((n) => n.id === args.id);
      if (args.action !== 'reply' || !note || args.note !== undefined)
        throw new Error('Expected reply and an existing note ID');
      if (args.status !== undefined && (args.status !== 'changed' || note.status === 'confirmed'))
        throw new Error('Only the reviewer may confirm or reopen notes');
      const reply = text(args.reply),
        status: Note['status'] = args.status ?? note.status;
      save(
        value.notes.map((n) => (n === note ? { ...n, reply, status, previousReply: false } : n)),
        scene
      );
    }
    return read(scene);
  }
  return {
    get: () => value,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    save,
    downloaded,
    read,
    update,
  };
}
export type ReviewStore = ReturnType<typeof createReviewStore>;
