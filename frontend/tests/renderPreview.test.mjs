import assert from "node:assert/strict";
import test from "node:test";
import {loadEditor as load} from './loadEditor.mjs';

const geometry = await load("renderPreviewGeometry");
const {parseRichText} = await load('textBox');
const {renderPreview} = await load("renderPreview");

const close = (actual, expected, tolerance = 1e-12) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);

test("render kernel loads in the shared module graph and requires a browser document", async () => {
  assert.equal(typeof renderPreview, "function");
  await assert.rejects(() => renderPreview({}, {}), /browser document/);
});

test("pose placement uses the canvas-centred Y-up formula and CSS matrix", () => {
  const canvasWidth = 300;
  const canvasHeight = 200;
  const element = { x: 120, y: 60 };

  assert.deepEqual(geometry.elementPlacement(element, undefined, canvasWidth, canvasHeight), {
    x: 120,
    y: 60,
    matrix: null
  });

  const identity = [1, 0, 0, 1, 10, -5];
  const translated = geometry.elementPlacement(element, identity, canvasWidth, canvasHeight);
  close(translated.x, 130);
  close(translated.y, 65);
  assert.deepEqual(translated.matrix, [1, -0, -0, 1]);

  const scaled = [2, 0, 0, 3, 0, 0];
  const scaledPoint = geometry.elementPlacement(element, scaled, canvasWidth, canvasHeight);
  close(scaledPoint.x, canvasWidth / 2 + 2 * (element.x - canvasWidth / 2));
  close(scaledPoint.y, canvasHeight / 2 - 3 * (canvasHeight / 2 - element.y));
  assert.deepEqual(scaledPoint.matrix, [2, -0, -0, 3]);

  const sheared = [0, -1, 1, 0, 4, 7];
  const shearedPoint = geometry.elementPlacement(element, sheared, canvasWidth, canvasHeight);
  close(shearedPoint.x, canvasWidth / 2 + (canvasHeight / 2 - element.y) + 4);
  close(shearedPoint.y, canvasHeight / 2 - (-(element.x - canvasWidth / 2)) - 7);
  assert.deepEqual(shearedPoint.matrix, [0, 1, -1, 0]);
});

test("stable draw order sorts bottom-to-top and keeps scene order on ties", () => {
  const items = [
    { id: "top-a", z: 2 },
    { id: "bottom", z: 0 },
    { id: "top-b", z: 2 },
    { id: "middle", z: 1 },
    { id: "broken", z: Number.NaN }
  ];
  assert.deepEqual(
    geometry.stableDrawOrder(items, (item) => item.z).map((item) => item.id),
    ["bottom", "broken", "middle", "top-a", "top-b"]
  );
});

test("crop and scale follow the existing preview policy", () => {
  assert.deepEqual(geometry.computeCrop(300, 200, undefined, 512), {
    crop: { x: 0, y: 0, width: 300, height: 200 },
    scale: 1,
    width: 300,
    height: 200
  });

  const downscaled = geometry.computeCrop(1000, 500, undefined, 512);
  assert.equal(downscaled.scale, 0.512);
  assert.deepEqual(downscaled.crop, { x: 0, y: 0, width: 1000, height: 500 });
  assert.equal(downscaled.width, 512);
  assert.equal(downscaled.height, 256);

  const region = geometry.computeCrop(1000, 500, { x: -10, y: 20, width: 110, height: 50 }, 400);
  assert.deepEqual(region.crop, { x: 0, y: 20, width: 100, height: 50 });
  assert.equal(region.scale, 4);
  assert.equal(region.width, 400);
  assert.equal(region.height, 200);

  assert.throws(() => geometry.computeCrop(0, 100, undefined, 512), /positive/);
  assert.throws(() => geometry.computeCrop(100, 100, { x: 0, y: 0, width: 0, height: 10 }, 512), /positive/);
  assert.throws(() => geometry.computeCrop(100, 100, { x: 500, y: 0, width: 10, height: 10 }, 512), /intersect/);
  assert.throws(() => geometry.computeCrop(100, 100, undefined, 0), /maxSize/);
});

test("preview time clamps to the clip exactly like sample_spine_pose", () => {
  assert.deepEqual(geometry.clampPreviewTime(0, 2.5), { time: 0, duration: 2.5, clamped: false });
  assert.deepEqual(geometry.clampPreviewTime(2.5, 2.5), { time: 2.5, duration: 2.5, clamped: false });
  assert.deepEqual(geometry.clampPreviewTime(9, 2.5), { time: 2.5, duration: 2.5, clamped: true });
  assert.deepEqual(geometry.clampPreviewTime(0.2, 0), { time: 0, duration: 0, clamped: true });
  assert.throws(() => geometry.clampPreviewTime(-0.1, 1), /non-negative/);
  assert.throws(() => geometry.clampPreviewTime(Number.NaN, 1), /non-negative/);
});

test("tint channels and shape polygons follow the stylesheet percentages", () => {
  assert.deepEqual(geometry.colorChannels("#ff8000"), [1, 128 / 255, 0]);
  assert.deepEqual(geometry.colorChannels("#0f0"), [0, 1, 0]);
  assert.deepEqual(geometry.colorChannels("not-a-color"), [1, 1, 1]);

  assert.deepEqual(geometry.shapePolygon("triangle", 100, 80), [[50, 0], [0, 80], [100, 80]]);
  assert.deepEqual(geometry.shapePolygon("five_point_star", 100, 100)[0], [50, 0]);
  assert.deepEqual(geometry.shapePolygon("five_point_star", 100, 100)[5], [50, 71]);
  assert.equal(geometry.shapePolygon("ellipse", 100, 100), null);
});

test("rich text parsing mirrors the editor tags without treating unknown tags as markup", () => {
  assert.deepEqual(parseRichText("plain"), [{ text: "plain", color: undefined, italic: false, size: undefined }]);
  assert.deepEqual(
    parseRichText("<color=red>A</color><i>B</i><size=30>C</size>"),
    [
      { text: "A", color: "#ff0000", italic: false, size: undefined },
      { text: "B", color: undefined, italic: true, size: undefined },
      { text: "C", color: undefined, italic: false, size: 30 }
    ]
  );
  assert.deepEqual(parseRichText("<color=#0f0><size=40>hi</size></color>"), [
    { text: "hi", color: "#00ff00", italic: false, size: 40 }
  ]);
  assert.deepEqual(parseRichText("<b>x</b>"), [{ text: "<b>x</b>", color: undefined, italic: false, size: undefined }]);
  assert.equal(parseRichText("")[0].text, '');
});
