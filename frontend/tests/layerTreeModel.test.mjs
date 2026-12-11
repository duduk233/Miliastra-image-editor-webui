import assert from "node:assert/strict";
import test from "node:test";
import { loadEditor } from "./loadEditor.mjs";

const L = await loadEditor("layerTreeModel");
const S = await loadEditor("sceneLayers");
const leaf = S.elementLayer;
const group = (id, children, overrides = {}) => ({ id, kind: "group", name: id, children, visible: true, locked: false, ...overrides });
const element = (id, overrides = {}) => ({
  id, name: id, type: "rectangle", x: 0, y: 0, width: 10, height: 10, rotation: 0,
  color: "#ff0000", opacity: 1, zIndex: 0, isBackground: false, ...overrides
});
const scene = (elements, layers, spine = null) => ({
  canvas: { width: 200, height: 200, background: "#ffffff" },
  elements,
  layers,
  spine,
  meta: { sourceType: "editor", sourceName: "test", warnings: [] },
  library: { activeCategory: "all", categories: [], baseShapePresets: [], savedItems: [] }
});
const labels = { typeLabel: type => ({ rectangle: "Rectangle", textbox: "Text Box", image: "Library Image" })[type] ?? type, groupLabel: "Group", missingLabel: "Layer" };
const ids = rows => rows.map(row => row.id);

test("rows follow display order, keep depth and expose subtree metadata", () => {
  const layers = [
    leaf("a"),
    group("g", [leaf("b"), group("nested", [leaf("c")])], { locked: true }),
    leaf("d")
  ];
  const rows = L.buildLayerRows(scene(["a", "b", "c", "d"].map(id => element(id)), layers), labels);
  assert.deepEqual(ids(rows), ["d", "g", "nested", "c", "b", "a"]);
  assert.deepEqual(rows.map(row => row.depth), [0, 0, 1, 2, 1, 0]);
  assert.deepEqual(rows.map(row => row.parentId), [null, null, "g", "nested", "g", null]);
  assert.equal(rows.find(row => row.id === "g").count, 2);
  assert.equal(rows.find(row => row.id === "nested").count, 1);
  assert.equal(rows.find(row => row.id === "c").locked, true);
  assert.equal(rows.find(row => row.id === "b").ownLocked, false);
  assert.equal(rows.find(row => row.id === "b").locked, true);
  assert.equal(rows.find(row => row.id === "a").nextSiblingId, "g");
  assert.equal(rows.find(row => row.id === "g").nextSiblingId, "d");
});

test("search matches name, type, color, asset id and rich text, keeping ancestors", () => {
  const layers = [group("g", [leaf("rose"), leaf("copy")]), leaf("picture")];
  const elements = [
    element("rose", { name: "Rose Petal", color: "#ff8800" }),
    element("copy", { name: "Caption", type: "textbox", textBox: { text: "<color=#fff>Hello</color> World" } }),
    element("picture", { name: "Sprite", type: "image", imageAssetId: 100200 })
  ];
  const rows = L.buildLayerRows(scene(elements, layers), labels);
  assert.deepEqual(ids(L.filterLayerRows(rows, { query: "rose" })), ["g", "rose"]);
  assert.deepEqual(ids(L.filterLayerRows(rows, { query: "text box" })), ["g", "copy"]);
  assert.deepEqual(ids(L.filterLayerRows(rows, { query: "#ff8800" })), ["g", "rose"]);
  assert.deepEqual(ids(L.filterLayerRows(rows, { query: "ff8800" })), ["g", "rose"]);
  assert.deepEqual(ids(L.filterLayerRows(rows, { query: "hello world" })), ["g", "copy"]);
  assert.deepEqual(ids(L.filterLayerRows(rows, { query: "100200" })), ["picture"]);
  assert.deepEqual(ids(L.filterLayerRows(rows, { query: "missing" })), []);
});

test("filters combine with search and use effective lock/visibility", () => {
  let layers = [group("g", [leaf("a"), leaf("b")], { locked: true }), group("empty", [])];
  let rows = L.buildLayerRows(scene([element("a", { name: "first" }), element("b", { name: "second" })], layers), labels);
  assert.deepEqual(ids(L.filterLayerRows(rows, { filter: "group" })), ["empty", "g"]);
  assert.deepEqual(ids(L.filterLayerRows(rows, { filter: "locked" })), ["g", "b", "a"]);
  assert.deepEqual(ids(L.filterLayerRows(rows, { filter: "locked", query: "second" })), ["g", "b"]);

  layers = [group("hidden", [leaf("c")], { visible: false }), leaf("d")];
  rows = L.buildLayerRows(scene(["c", "d"].map(id => element(id)), layers), labels);
  assert.deepEqual(ids(L.filterLayerRows(rows, { filter: "hidden" })), ["hidden", "c"]);
});

test("animation, mask, changed and AI scope metadata drive their filters", () => {
  const layers = [
    group("anim", [leaf("a")]),
    group("maskedGroup", [leaf("masked"), leaf("plain")]),
    group("changedGroup", [leaf("changedLeaf")])
  ];
  const elements = [
    element("a"), element("plain"),
    element("masked", { luaMask: { enabled: true, imageId: 100001 } }),
    element("changedLeaf")
  ];
  const spine = { skeleton: { skeleton: {}, bones: [], animations: {} }, animation: "idle", bindings: [{ layerId: "anim" }] };
  const rows = L.buildLayerRows(scene(elements, layers, spine), {
    ...labels,
    changedIds: new Set(["changedGroup", "changedLeaf"]),
    aiScope: "changedGroup"
  });
  assert.deepEqual(ids(L.filterLayerRows(rows, { filter: "animated" })), ["anim"]);
  assert.deepEqual(ids(L.filterLayerRows(rows, { filter: "masked" })), ["maskedGroup", "masked"]);
  assert.deepEqual(ids(L.filterLayerRows(rows, { filter: "changed" })), ["changedGroup", "changedLeaf"]);
  const changedGroupRow = rows.find(row => row.id === "changedGroup");
  assert.equal(changedGroupRow.changed, true);
  assert.equal(changedGroupRow.aiScope, true);
  assert.equal(rows.find(row => row.id === "maskedGroup").maskCount, 1);
  assert.equal(rows.find(row => row.id === "plain").maskCount, 0);
});

test("collapsed groups hide descendants only in their current mode", () => {
  const layers = [leaf("a"), group("g", [leaf("b"), leaf("c")])];
  const rows = L.buildLayerRows(scene(["a", "b", "c"].map(id => element(id)), layers), labels);
  assert.deepEqual(ids(L.filterLayerRows(rows, { collapsed: new Set(["g"]) })), ["g", "a"]);
  assert.deepEqual(ids(L.filterLayerRows(rows, { query: "b" })), ["g", "b"]);
  assert.deepEqual(ids(L.filterLayerRows(rows, { query: "b", collapsed: new Set(["g"]) })), ["g"]);
  assert.deepEqual(L.collapsedAncestors(rows, ["b"], new Set(["g"])), ["g"]);
  assert.deepEqual(L.collapsedAncestors(rows, ["g"], new Set(["g"])), []);
});

test("expanding removes collapsed ids, toggling is reversible and selection lookup uses latest rows", () => {
  const layers = [leaf("a"), group("g", [group("nested", [leaf("b")])])];
  const rows = L.buildLayerRows(scene(["a", "b"].map(id => element(id)), layers), labels);
  const before = new Set(["g", "nested"]);
  const expanded = L.expandCollapsed(before, ["g"]);
  assert.deepEqual([...expanded], ["nested"]);
  assert.deepEqual([...before], ["g", "nested"]);
  assert.deepEqual([...L.expandCollapsed(before, ["g", "nested"])], []);
  assert.deepEqual([...L.toggleCollapsed(before, "g")], ["nested"]);
  assert.deepEqual([...L.toggleCollapsed(before, "other")], ["g", "nested", "other"]);
  assert.equal(L.firstKnownSelection(rows, ["gone", "b", "a"]), "b");
  assert.equal(L.firstKnownSelection(rows, ["gone"]), null);
});

test("indent compresses deep levels without overflowing the panel", () => {
  assert.equal(L.layerIndent(0), 0);
  assert.equal(L.layerIndent(5), 60);
  assert.equal(L.layerIndent(6), 66);
  assert.equal(L.layerIndent(20), 90);
  assert.ok(L.layerGuideLeft(9) > L.layerGuideLeft(3));
});

test("drop preview rejects self, descendants and nested bound groups", () => {
  const layers = [
    group("anim", [leaf("a")]),
    group("plain", [leaf("b"), group("inner", [leaf("c")])]),
    group("animB", [leaf("d")]),
    group("outer", [group("boundChild", [leaf("e")])])
  ];
  const spine = {
    skeleton: { skeleton: {}, bones: [], animations: {} }, animation: "idle",
    bindings: [{ layerId: "anim" }, { layerId: "animB" }, { layerId: "boundChild" }]
  };
  const rows = L.buildLayerRows(scene(["a", "b", "c", "d", "e"].map(id => element(id)), layers, spine), labels);
  const drop = (drag, target, zone) => L.resolveLayerDrop(L.createLayerDropContext(rows, drag), target, zone);

  assert.equal(drop(["inner"], "inner", "inside").valid, false);
  assert.equal(drop(["plain"], "inner", "inside").valid, false);
  assert.equal(drop(["inner"], "c", "above").valid, false);
  assert.equal(drop(["inner"], "c", "inside").valid, false);
  assert.equal(drop(["anim"], "a", "inside").valid, false);
  assert.equal(drop(["b"], "anim", "inside").valid, true);
  assert.equal(drop(["animB"], "anim", "inside").valid, false);
  assert.equal(drop(["d"], "anim", "inside").valid, true);
  assert.equal(drop(["anim"], "plain", "inside").valid, true);
  assert.equal(drop(["outer"], "anim", "inside").valid, false);
  assert.equal(drop(["animB"], "b", "above").valid, true);
  assert.equal(drop(["animB"], "a", "above").valid, false);
  assert.equal(L.createLayerDropContext(rows, ["missing"]).invalid, true);
});

test("drop preview returns the insertion coordinates moveLayers expects", () => {
  const layers = [leaf("a"), group("g", [leaf("b"), leaf("c")]), leaf("d")];
  const rows = L.buildLayerRows(scene(["a", "b", "c", "d"].map(id => element(id)), layers), labels);
  const context = L.createLayerDropContext(rows, ["a"]);
  assert.deepEqual(L.resolveLayerDrop(context, "g", "above"), { valid: true, zone: "above", parentId: null, beforeId: "d" });
  assert.deepEqual(L.resolveLayerDrop(context, "g", "below"), { valid: true, zone: "below", parentId: null, beforeId: "g" });
  assert.deepEqual(L.resolveLayerDrop(context, "c", "below"), { valid: true, zone: "below", parentId: "g", beforeId: "c" });
  assert.deepEqual(L.resolveRootDrop(context), { valid: true, zone: "inside", parentId: null, beforeId: null });
  assert.equal(L.zoneForPointer(10, 0, 100, true), "above");
  assert.equal(L.zoneForPointer(50, 0, 100, true), "inside");
  assert.equal(L.zoneForPointer(90, 0, 100, true), "below");
  assert.equal(L.zoneForPointer(50, 0, 100, false), "below");
});
