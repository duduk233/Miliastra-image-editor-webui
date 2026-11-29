import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
const source = ts.transpileModule(readFileSync(new URL('../src/sceneLayers.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext }
}).outputText;
const L = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const leaf = L.elementLayer;
const group = (id, children, overrides = {}) => ({ id, kind: 'group', name: id, children, visible: true, locked: false, ...overrides });
const scene = () => ({ canvas: { width: 200, height: 200 }, elements: ['a', 'b', 'c', 'd'].map((id, zIndex) =>
  ({ id, type: 'rectangle', x: 20 + zIndex * 30, y: 50, width: 20, height: 20, zIndex, textBox: { text: id } })) });
const order = s => s.elements.map(e => e.id);

test('legacy layers synthesize from zIndex; explicit tree derives contiguous global order', () => {
  const s = scene(); s.elements.reverse();
  assert.deepEqual(L.layersOf(s).map(n => n.id), ['a', 'b', 'c', 'd']);
  const next = L.normalizeSceneLayers({ ...s, layers: [leaf('d'), group('g', [leaf('b'), leaf('a')]), leaf('c')] });
  assert.deepEqual(order(next), ['d', 'b', 'a', 'c']);
  assert.deepEqual(next.elements.map(e => e.zIndex), [0, 1, 2, 3]);
});

test('grouping rejects gaps and different parents without modifying the input', () => {
  const s = L.groupLayers(scene(), ['b', 'c'], 'g', 'pair'), before = structuredClone(s);
  assert.throws(() => L.groupLayers(s, ['a', 'd'], 'bad', ''), /请先调整层级/);
  assert.throws(() => L.groupLayers(s, ['a', 'b'], 'bad', ''), /请先调整层级/);
  assert.deepEqual(s, before);
  const nested = L.groupLayers(s, ['a', 'g'], 'outer', 'outer');
  assert.equal(nested.layers[0].children[1].id, 'g');
  assert.deepEqual(order(nested), ['a', 'b', 'c', 'd']);
});

test('ungroup preserves effective visibility and lock without losing layout or order', () => {
  let s = L.groupLayers(scene(), ['b', 'c'], 'g', 'pair');
  s = L.patchLayer(s, 'g', { visible: false, locked: true });
  const next = L.ungroupLayers(s, ['g']);
  assert.deepEqual(next.elements, s.elements);
  assert.deepEqual(L.visibleElements(next).map(e => e.id), ['a', 'd']);
  assert.equal(L.layerIndex(next.layers).get('c').locked, true);
});

test('selection follows group count; child lock does not lock its parent', () => {
  let s = L.groupLayers(scene(), ['a', 'b'], 'one', 'one');
  assert.equal(L.canvasSelectionTarget(s, 'a', null), 'a');
  s = L.groupLayers(s, ['c', 'd'], 'two', 'two');
  assert.equal(L.canvasSelectionTarget(s, 'a', null), 'one');
  assert.equal(L.canvasSelectionTarget(s, 'a', 'one'), 'a');
  assert.equal(L.canvasSelectionTarget(s, 'c', 'one'), null);
  s = L.patchLayer(s, 'a', { locked: true });
  assert.equal(L.canvasSelectionTarget(s, 'a', null), 'one');
  assert.equal(L.canvasSelectionTarget(s, 'a', 'one'), null);
  s = L.patchLayer(s, 'one', { locked: true });
  assert.equal(L.canvasSelectionTarget(s, 'b', null), null);
  s = L.patchLayer(s, 'one', { locked: false });
  assert.equal(L.layerIndex(s.layers).get('a').locked, true);
  assert.equal(L.layerIndex(s.layers).get('b').locked, false);
});

test('nested hidden nodes retain their own state when the parent becomes visible', () => {
  let s = L.groupLayers(scene(), ['a', 'b'], 'g', 'g');
  s = L.patchLayer(L.patchLayer(s, 'a', { visible: false }), 'g', { visible: false });
  assert.deepEqual(L.visibleElements(s).map(e => e.id), ['c', 'd']);
  s = L.patchLayer(s, 'g', { visible: true });
  assert.deepEqual(L.visibleElements(s).map(e => e.id), ['b', 'c', 'd']);
});

test('reparenting preserves coordinates and prevents self/descendant cycles', () => {
  const s = L.groupLayers(L.groupLayers(scene(), ['a', 'b'], 'g', 'g'), ['g', 'c'], 'outer', 'outer');
  for (const parent of ['g', 'outer']) assert.throws(() => L.moveLayers(s, ['outer'], parent), /自身/);
  const moved = L.moveLayers(s, ['b'], null, 'd');
  assert.equal(L.layerIndex(moved.layers).get('b').parentId, null);
  assert.deepEqual(moved.elements.find(e => e.id === 'b'), { ...s.elements.find(e => e.id === 'b'), zIndex: 2 });
  assert.deepEqual(order(moved), ['a', 'c', 'b', 'd']);
});

test('sibling insertion uses selected node parent; no selection uses entered scope', () => {
  const s = L.groupLayers(scene(), ['a', 'b'], 'g', 'g');
  assert.deepEqual(L.insertionTarget(s, ['a'], null), { parentId: 'g', beforeId: 'b' });
  assert.deepEqual(L.insertionTarget(s, ['g'], 'g'), { parentId: null, beforeId: 'c' });
  assert.deepEqual(L.insertionTarget(s, [], 'g'), { parentId: 'g', beforeId: null });
  assert.deepEqual(L.insertionTarget(s, [], null), { parentId: null, beforeId: null });
  assert.deepEqual(L.insertionTarget(L.removeLayers(s, ['g']), ['g'], 'g'), { parentId: null, beforeId: null });
});

test('copy and saved fragment insertion rebuild every ID and preserve nested member data', () => {
  let s = L.groupLayers(scene(), ['a', 'b'], 'g', 'g');
  s = L.patchLayer(s, 'a', { visible: false, locked: true });
  const fragment = L.copyLayers(s, ['g', 'a']);
  let serial = 0;
  const cloned = L.cloneLayers(fragment, () => `copy-${++serial}`, 10, 20);
  assert.deepEqual(cloned.elements.map(e => [e.id, e.x, e.y]), [['copy-2', 30, 70], ['copy-3', 60, 70]]);
  assert.equal(cloned.layers[0].children[0].locked, true);
  cloned.elements[0].textBox.text = 'changed';
  assert.equal(s.elements[0].textBox.text, 'a');
  const added = L.insertLayers(s, cloned, null, 'c');
  assert.deepEqual(order(added), ['a', 'b', 'copy-2', 'copy-3', 'c', 'd']);
  assert.deepEqual(L.selectedLeafIds(added, ['copy-1', 'copy-2']), ['copy-2', 'copy-3']);
  assert.deepEqual(order(L.removeLayers(added, ['copy-1', 'copy-2'])), order(s));
});

test('reordering moves groups as a block; zIndex cannot interleave a group', () => {
  const s = L.groupLayers(scene(), ['a', 'b'], 'g', 'g');
  assert.deepEqual(order(L.reorderLayers(s, ['g'], 'up')), ['c', 'a', 'b', 'd']);
  assert.deepEqual(order(L.reorderLayers(s, ['a'], 'top')), ['b', 'a', 'c', 'd']);
  assert.throws(() => L.sortLayersByElements({ ...s, elements: s.elements.map(e => e.id === 'a' ? { ...e, zIndex: 2.5 } : e) }), /split a group/);
});

test('empty groups survive clone/normalization and depth and ID collisions are bounded', () => {
  const s = L.insertLayers(scene(), { elements: [], layers: [group('empty', [])] }, null);
  assert.equal(L.copyLayers(s, ['empty']).layers.length, 1);
  assert.throws(() => L.groupLayers(s, ['a'], 'b', ''), /Duplicate/);
  assert.throws(() => L.normalizeSceneLayers({ ...scene(), layers: [group('a', [])] }), /collision/);
  let node = leaf('a');
  for (let i = 0; i < 34; i++) node = group(`nested-${i}`, [node]);
  assert.throws(() => L.normalizeSceneLayers({ ...scene(), layers: [node] }), /deep/);
});
