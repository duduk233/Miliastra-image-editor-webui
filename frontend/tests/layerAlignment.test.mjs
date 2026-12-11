import assert from 'node:assert/strict';
import test from 'node:test';
import { loadEditor } from './loadEditor.mjs';

const L = await loadEditor('alignLayers');
const element = (id, x, y, width = 20, height = 10, extra = {}) => ({
  id, name: id, type: 'rectangle', x, y, width, height, rotation: 0,
  color: '#000000', opacity: 1, zIndex: 0, isBackground: false, ...extra
});
const leaf = (id, overrides = {}) => ({ id, kind: 'element', visible: true, locked: false, ...overrides });
const group = (id, children, overrides = {}) => ({ id, kind: 'group', name: id, visible: true, locked: false, children, ...overrides });
const scene = (elements, layers, extra = {}) => ({
  canvas: { width: 300, height: 300, background: '#ffffff' },
  elements: elements.map((item, zIndex) => ({ ...item, zIndex })),
  layers,
  meta: { sourceType: 'editor', sourceName: 'test', warnings: [] },
  library: { activeCategory: '', categories: [], baseShapePresets: [], savedItems: [] },
  ...extra
});
const positions = (current, ids) => ids.map(id => {
  const item = current.elements.find(entry => entry.id === id);
  return [item.x, item.y];
});

test('six alignment modes use the union frame of the selected roots', () => {
  const source = scene([
    element('a', 10, 10, 20, 10),
    element('b', 50, 40, 40, 20),
    element('c', 100, 80, 10, 30)
  ], [leaf('a'), leaf('b'), leaf('c')]);
  const ids = ['a', 'b', 'c'];
  assert.deepEqual(positions(L.alignLayers(source, ids, 'left'), ids), [[10, 10], [20, 40], [5, 80]]);
  assert.deepEqual(positions(L.alignLayers(source, ids, 'center'), ids), [[52.5, 10], [52.5, 40], [52.5, 80]]);
  assert.deepEqual(positions(L.alignLayers(source, ids, 'right'), ids), [[95, 10], [85, 40], [100, 80]]);
  assert.deepEqual(positions(L.alignLayers(source, ids, 'top'), ids), [[10, 10], [50, 15], [100, 20]]);
  assert.deepEqual(positions(L.alignLayers(source, ids, 'middle'), ids), [[10, 50], [50, 50], [100, 50]]);
  assert.deepEqual(positions(L.alignLayers(source, ids, 'bottom'), ids), [[10, 90], [50, 85], [100, 80]]);
  assert.deepEqual(positions(source, ids), [[10, 10], [50, 40], [100, 80]]);
});

test('groups move as one rigid unit and parent/child duplicates count once', () => {
  const source = scene([
    element('a', 10, 10, 20, 10),
    element('b', 40, 30, 20, 10),
    element('c', 100, 100, 20, 20)
  ], [group('g', [leaf('a'), leaf('b')]), leaf('c')]);
  const next = L.alignLayers(source, ['g', 'a', 'b', 'c'], 'right');
  assert.deepEqual(positions(next, ['a', 'b', 'c']), [[70, 10], [100, 30], [100, 100]]);
  assert.equal(next.elements[0].x - source.elements[0].x, next.elements[1].x - source.elements[1].x);
  assert.deepEqual(next.elements[0].y - source.elements[0].y, next.elements[1].y - source.elements[1].y);
  assert.equal(next.elements[2], source.elements[2]);
  assert.equal(next.layers, source.layers);
  const explicit = L.alignLayers(source, ['g', 'c'], 'right');
  assert.deepEqual(positions(next, ['a', 'b', 'c']), positions(explicit, ['a', 'b', 'c']));
  const state = L.layerAlignmentState(source, ['g', 'a', 'b', 'c']);
  assert.deepEqual(state.roots, ['g', 'c']);
  assert.equal(state.items.length, 2);
});

test('empty groups are ignored, and one drawable root is a no-op', () => {
  const source = scene([
    element('a', 10, 10, 20, 10),
    element('b', 50, 20, 20, 10)
  ], [group('empty', []), leaf('a'), leaf('b')]);
  const state = L.layerAlignmentState(source, ['empty', 'a', 'b']);
  assert.equal(state.roots.length, 3);
  assert.equal(state.items.length, 2);
  assert.equal(state.canAlign, true);
  assert.deepEqual(positions(L.alignLayers(source, ['empty', 'a', 'b'], 'left'), ['a', 'b']), [[10, 10], [10, 20]]);
  assert.equal(L.alignLayers(source, ['empty', 'a'], 'left'), source);
  assert.equal(L.layerAlignmentState(source, ['empty']).items.length, 0);
  assert.equal(L.alignLayers(source, ['empty'], 'left'), source);
});

test('effective root locks disable every operation without touching the scene', () => {
  const source = scene([
    element('a', 10, 10),
    element('b', 50, 20),
    element('c', 90, 30)
  ], [group('locked', [leaf('a'), leaf('b')], { locked: true }), leaf('c')]);
  const state = L.layerAlignmentState(source, ['locked', 'c']);
  assert.equal(state.locked, true);
  assert.equal(state.canAlign, false);
  assert.equal(state.canDistribute, false);
  for (const mode of ['left', 'center', 'right', 'top', 'middle', 'bottom', 'horizontal', 'vertical']) {
    assert.equal(L.alignLayers(source, ['locked', 'c'], mode), source);
  }
});

test('animation-binding edits only translate element coordinates and keep the binding', () => {
  const spine = {
    skeleton: { skeleton: { spine: '4.2' }, bones: [], animations: {} },
    animation: 'idle',
    bindings: [{ layerId: 'g', offset: [3, 4] }]
  };
  const source = scene([
    element('a', 10, 10, 20, 10, { textBox: { text: 'hello' } }),
    element('b', 40, 30, 20, 10),
    element('c', 0, 100, 20, 20)
  ], [group('g', [leaf('a'), leaf('b')]), leaf('c')], { spine });
  const next = L.alignLayers(source, ['g', 'c'], 'left');
  assert.equal(next.spine, source.spine);
  assert.deepEqual(next.spine.bindings, [{ layerId: 'g', offset: [3, 4] }]);
  assert.equal(next.elements[0].textBox, source.elements[0].textBox);
  assert.equal(next.elements[0].width, source.elements[0].width);
  assert.equal(next.elements[0].x, 0);
  assert.equal(next.elements[1].x, 30);
  assert.equal(next.elements[0].x - source.elements[0].x, next.elements[1].x - source.elements[1].x);
});

test('horizontal distribution sorts by left edge and preserves equal gaps and both ends', () => {
  const source = scene([
    element('a', 10, 10, 20, 10),
    element('b', 50, 20, 40, 10),
    element('c', 115, 30, 10, 10)
  ], [leaf('a'), leaf('b'), leaf('c')]);
  const next = L.alignLayers(source, ['b', 'a', 'c'], 'horizontal');
  assert.deepEqual(positions(next, ['a', 'b', 'c']), [[10, 10], [65, 20], [115, 30]]);
  assert.equal(next.elements[1].x - next.elements[1].width / 2 - (next.elements[0].x + next.elements[0].width / 2), 25);
  assert.equal(next.elements[2].x - next.elements[2].width / 2 - (next.elements[1].x + next.elements[1].width / 2), 25);
  assert.equal(next.elements[0].x - next.elements[0].width / 2, 0);
  assert.equal(next.elements[2].x + next.elements[2].width / 2, 120);
});

test('vertical distribution uses the same end-preserving gaps', () => {
  const source = scene([
    element('a', 10, 100, 10, 10),
    element('b', 20, 20, 10, 20),
    element('c', 30, 145, 10, 30)
  ], [leaf('a'), leaf('b'), leaf('c')]);
  const next = L.alignLayers(source, ['a', 'b', 'c'], 'vertical');
  assert.deepEqual(positions(next, ['a', 'b', 'c']), [[10, 80], [20, 20], [30, 145]]);
  assert.equal(next.elements[0].y - next.elements[0].height / 2 - (next.elements[1].y + next.elements[1].height / 2), 45);
  assert.equal(next.elements[2].y - next.elements[2].height / 2 - (next.elements[0].y + next.elements[0].height / 2), 45);
});

test('distribution needs at least three drawable roots', () => {
  const two = scene([
    element('a', 10, 10),
    element('b', 50, 20)
  ], [leaf('a'), leaf('b')]);
  assert.equal(L.layerAlignmentState(two, ['a', 'b']).canDistribute, false);
  assert.equal(L.alignLayers(two, ['a', 'b'], 'horizontal'), two);
  assert.equal(L.alignLayers(two, ['a', 'b'], 'vertical'), two);
  const empty = scene([
    element('a', 10, 10),
    element('b', 50, 20)
  ], [group('empty', []), leaf('a'), leaf('b')]);
  assert.equal(L.alignLayers(empty, ['empty', 'a', 'b'], 'horizontal'), empty);
});

test('rotated bounds follow the existing projected-box rule', () => {
  const source = scene([
    element('a', 50, 50, 20, 10),
    element('b', 100, 100, 20, 10, { rotation: 90 })
  ], [leaf('a'), leaf('b')]);
  const state = L.layerAlignmentState(source, ['a', 'b']);
  assert.deepEqual(state.items[1].bounds, { x: 95, y: 90, width: 10, height: 20 });
  const next = L.alignLayers(source, ['a', 'b'], 'top');
  assert.deepEqual(positions(next, ['a', 'b']), [[50, 50], [100, 55]]);
  assert.deepEqual(L.layerAlignmentState(next, ['a', 'b']).items[1].bounds, { x: 95, y: 45, width: 10, height: 20 });
});

test('already aligned selections keep the original scene reference', () => {
  const source = scene([
    element('a', 10, 10, 20, 10),
    element('b', 20, 40, 40, 10),
    element('c', 5, 80, 10, 10)
  ], [leaf('a'), leaf('b'), leaf('c')]);
  assert.equal(L.alignLayers(source, ['a', 'b', 'c'], 'left'), source);
  const distributed = scene([
    element('a', 10, 10, 20, 10),
    element('b', 65, 20, 40, 10),
    element('c', 115, 30, 10, 10)
  ], [leaf('a'), leaf('b'), leaf('c')]);
  assert.equal(L.alignLayers(distributed, ['a', 'b', 'c'], 'horizontal'), distributed);
});
