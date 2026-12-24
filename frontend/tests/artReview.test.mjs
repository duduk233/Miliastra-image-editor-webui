import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEditor } from './loadEditor.mjs';

const { createNote, createReviewStore, hits, restoreNotes, breaksProtection, describeNotes, editNote } =
  await loadEditor('artReview');
const { fit, focusMark, handles, moveHandle } = await loadEditor('reviewGeometry');
const layer = (id) => ({ id, kind: 'element', visible: true, locked: false });
const group = (id, children) => ({ ...layer(id), kind: 'group', name: id, children });
const scene = {
  canvas: { width: 100, height: 100 },
  layers: [
    group('outer', [layer('below'), group('inner', [{ ...layer('top'), locked: true }])]),
    { ...layer('hidden'), visible: false },
  ],
  elements: ['below', 'top', 'hidden'].map((id, zIndex) => ({
    id,
    zIndex,
    x: 50,
    y: 50,
    width: 22,
    height: 4,
    rotation: 90,
    type: 'rectangle',
  })),
};
const from = { x: 50, y: 58 },
  mark = { type: 'point', from, to: from };

test('projected, stacked hits include locked layers and groups, excluding hidden and missed layers', () => {
  assert.deepEqual(hits(scene, mark), { ids: ['top', 'below'], inside: [], groups: ['inner', 'outer'] });
  assert.deepEqual(createNote(scene, mark).targetIds, ['top']);
  assert.deepEqual(hits(scene, { ...mark, from: { x: 58, y: 50 } }).ids, []);
  const box = createNote(scene, { type: 'box', from: { x: 80, y: 65 }, to: { x: 40, y: 30 } });
  assert.deepEqual(box.targetIds, ['top', 'below']);
  assert.deepEqual(describeNotes(scene, [box])[0].rect, { x: 40, y: 30, width: 40, height: 35 });
});

test('a small marquee binds contained shapes, not a full-screen background behind them', () => {
  const art = { ...scene, elements: scene.elements.map((e) => (e.id === 'below' ? { ...e, width: 100, height: 100 } : e)) };
  const box = createNote(art, { type: 'box', from: { x: 70, y: 70 }, to: { x: 30, y: 30 } });
  assert.deepEqual(box.targetIds, ['top']);
  assert.deepEqual(hits(art, box).ids, ['top', 'below']);
  assert.deepEqual(hits(art, box).inside, ['top']);
});

test('rework stays actionable across text and handle edits, until the next AI reply', () => {
  const note = { ...createNote(scene, mark), status: 'changed', reply: 'Moved' };
  const requested = editNote(note, { status: 'rework' });
  const updated = editNote(editNote(requested, { text: 'Move it again' }), moveHandle(requested, 'from', { x: 7, y: 2 }));
  assert.deepEqual(updated, {
    ...note,
    from: { x: 7, y: 2 },
    to: { x: 7, y: 2 },
    text: 'Move it again',
    status: 'rework',
    previousReply: true,
  });
  const store = createReviewStore();
  store.save([updated], scene);
  const result = store.update(scene, {
    action: 'reply',
    reviewRevision: 1,
    id: updated.id,
    reply: 'Moved again',
    status: 'changed',
  });
  assert.equal(result.notes[0].previousReply, false);
  assert.equal(result.notes[0].reply, 'Moved again');
});

test('arrow endpoints and all four box corners move independently, also for reversed boxes', () => {
  const box = { type: 'box', from: { x: 80, y: 70 }, to: { x: 20, y: 30 } },
    p = { x: 70, y: 50 };
  assert.equal(handles(box).length, 4);
  assert.deepEqual(moveHandle(box, 'fromX', p), { type: 'box', from: { x: 70, y: 70 }, to: { x: 20, y: 50 } });
  assert.deepEqual(moveHandle(box, 'fromY', p), { type: 'box', from: { x: 80, y: 50 }, to: { x: 70, y: 30 } });
  const arrow = { ...box, type: 'arrow' };
  assert.equal(handles(arrow).length, 2);
  assert.deepEqual(moveHandle(arrow, 'from', p), { ...arrow, from: p });
  assert.deepEqual(moveHandle(arrow, 'to', p), { ...arrow, to: p });
});

test('selecting a different marker refocuses zoomed views using canvas fractions', () => {
  assert.deepEqual(focusMark({ ...fit, x: 0.01, y: 0.99, zoom: 5 }, mark, scene.canvas), { zoom: 5, x: 0.5, y: 0.58 });
  assert.deepEqual(focusMark({ ...fit, x: 20 }, mark, scene.canvas), fit);
});

test('group and individual protection covers descendants, additions and ancestor flags, leaving siblings editable', () => {
  const change = (fn) => {
    const after = structuredClone(scene);
    fn(after);
    return after;
  };
  assert(
    breaksProtection(
      scene,
      change((s) => s.elements[1].x++),
      ['outer']
    )
  );
  assert(
    breaksProtection(
      scene,
      change((s) => (s.layers[0].visible = false)),
      ['top']
    )
  );
  assert(
    breaksProtection(
      scene,
      change((s) => s.layers[0].children.push(layer('new'))),
      ['outer']
    )
  );
  assert(
    !breaksProtection(
      scene,
      change((s) => s.elements[0].x++),
      ['top']
    )
  );
  assert(
    !breaksProtection(
      scene,
      change((s) => s.elements.forEach((e) => e.zIndex++)),
      ['outer']
    )
  );
});

test('sidecar restore preserves missing targets, text and user decisions, without reusing old note IDs', () => {
  const note = {
    ...createNote(scene, mark),
    text: 'obsolete',
    status: 'confirmed',
    targetIds: ['gone'],
    referenceId: 'removed',
  };
  const file = { format: 'art-review-v1', width: 100, height: 100, notes: [note] };
  const restored = restoreNotes(scene, JSON.stringify(file));
  assert.notEqual(restored[0].id, note.id);
  assert.deepEqual({ ...restored[0], id: note.id }, note);
  assert.deepEqual(describeNotes(scene, restored)[0].missingIds, ['gone', 'removed']);
  for (const extra of [
    { width: 101 },
    { format: 'other' },
    { notes: Array(101).fill(note) },
    { notes: [{ ...note, status: 'bad' }] },
  ])
    assert.throws(() => restoreNotes(scene, JSON.stringify({ ...file, ...extra })));
});

test('first note anchors the comparison until the review is cleared', () => {
  const store = createReviewStore(),
    note = createNote(scene, mark);
  store.save([note], scene);
  store.save([{ ...note, text: 'new' }], structuredClone(scene));
  assert.equal(store.get().baseline, scene);
  store.save([]);
  assert.equal(store.get().baseline, undefined);
  assert.equal(store.get().revision, 3);
});

test('saving the current file clears the warning without invalidating AI replies, a stale export cannot clear it', () => {
  const store = createReviewStore(),
    note = createNote(scene, mark);
  store.save([note], scene);
  assert.equal(store.get().dirty, true);
  store.downloaded(1);
  assert.equal(store.get().dirty, false);
  assert.equal(store.get().revision, 1);
  const reply = store.update(scene, { action: 'reply', id: note.id, reply: 'Ready', reviewRevision: 1 });
  assert.equal(reply.ok, true);
  store.downloaded(1);
  assert.equal(store.get().dirty, true);
  store.save([note], scene, true);
  assert.equal(store.get().dirty, false);
  store.save([]);
  assert.equal(store.get().dirty, false);
});

test('shrinking the artwork preserves original marker positions on import and signals out-of-canvas notes', () => {
  const cropped = { ...scene, canvas: { width: 30, height: 30 } };
  const note = createNote(scene, mark);
  const file = { format: 'art-review-v1', ...cropped.canvas, notes: [note] };
  const [restored] = restoreNotes(cropped, JSON.stringify(file));
  assert.deepEqual(restored.from, from);
  assert.equal(describeNotes(cropped, [restored])[0].outsideCanvas, true);
  assert.equal(describeNotes(scene, [restored])[0].outsideCanvas, undefined);
  assert.throws(() => createReviewStore().update(cropped, { action: 'add', reviewRevision: 0, note }));
});
