import assert from "node:assert/strict";
import test from "node:test";
import { loadEditor as load } from "./loadEditor.mjs";

const clip = await load("depthClip");
const close = (actual, expected, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);

const face = (overrides = {}) => ({
  width: 18,
  height: 240,
  rotation: 0,
  rotationX: 0,
  rotationY: 0,
  ...overrides
});

test("TILE-DIE 01: +51 and -51 X tilt cut one side at the 63-unit near plane", () => {
  const positive = clip.elementNearClip(face({ rotationX: 51 }));
  assert.equal(positive.status, "partial");
  const positiveYs = positive.polygon.map(([, y]) => y);
  close(Math.max(...positiveYs), 63 / Math.sin(51 * Math.PI / 180), 1e-9);
  close(Math.min(...positiveYs), -120);
  // 63 / tan(51) = 51.0 canvas units from the centre in the projected view.
  const cutY = Math.max(...positiveYs);
  close(cutY * Math.cos(51 * Math.PI / 180), 51.0166, 1e-3);
  const css = clip.elementNearClipCss(face({ rotationX: 51 }));
  assert.match(css, /^polygon\(/);
  const positivePercent = ((cutY + 120) / 240 * 100).toFixed(4);
  assert.ok(css.includes(`${Number(positivePercent)}%`), css);

  const negative = clip.elementNearClip(face({ rotationX: -51 }));
  assert.equal(negative.status, "partial");
  const negativeYs = negative.polygon.map(([, y]) => y);
  const negativeCut = Math.min(...negativeYs);
  close(negativeCut, -63 / Math.sin(51 * Math.PI / 180), 1e-9);
  close(Math.max(...negativeYs), 120);
  const negativePercent = ((negativeCut + 120) / 240 * 100).toFixed(4);
  assert.ok(clip.elementNearClipCss(face({ rotationX: -51 })).includes(`${Number(negativePercent)}%`));
});

test("tilted parents clip through the composed matrix, not a parent rectangle", () => {
  const child = clip.localFaceMatrix(face());
  const parentY = clip.localFaceMatrix({ rotation: 0 }, { scaleY: Math.cos(51 * Math.PI / 180) });
  const full = clip.faceNearClip(18, 240, clip.composeSpatial(parentY, child));
  assert.equal(full.status, "full", "the flat TD01 D ruler has no depth");

  const parentZ = clip.localFaceMatrix({ rotation: 0 }, { scaleZ: 0.1 });
  const scaled = clip.faceNearClip(18, 240,
    clip.composeSpatial(parentZ, clip.localFaceMatrix(face({ rotationX: 51 }))));
  assert.equal(scaled.status, "full", "parent Z scale 0.1 reduces the child's depth below 63");

  const nested = clip.faceNearClip(18, 240,
    clip.composeSpatial(clip.localFaceMatrix(face({ rotationX: 30 })),
      clip.localFaceMatrix(face({ rotationX: 30 }))));
  assert.equal(nested.status, "partial");
});

test("eccentric origins and Z translation move the clipping boundary", () => {
  const centred = clip.faceNearClip(18, 240, clip.localFaceMatrix(face({ rotationX: 51 })));
  const eccentric = clip.faceNearClip(18, 240,
    clip.localFaceMatrix(face({ rotationX: 51 }), { originY: 30 }));
  assert.ok(Math.max(...eccentric.polygon.map(([, y]) => y))
    > Math.max(...centred.polygon.map(([, y]) => y)));

  const behind = clip.faceNearClip(18, 240,
    clip.localFaceMatrix(face(), { z: -100 }));
  assert.equal(behind.status, "empty");
});

test("text scaling participates in the face depth before the near-plane cut", () => {
  const normal = clip.elementNearClip(face({ rotationX: 51, type: "textbox" }));
  const scaled = clip.elementNearClip(face({
    rotationX: 51, type: "textbox", textBox: { scaleX: 1, scaleY: 2 }
  }));
  assert.equal(scaled.status, "partial");
  assert.ok(Math.max(...scaled.polygon.map(([, y]) => y))
    < Math.max(...normal.polygon.map(([, y]) => y)));
  close(Math.max(...scaled.polygon.map(([, y]) => y)), 63 / (2 * Math.sin(51 * Math.PI / 180)), 1e-9);
  const css = clip.elementNearClipCss(face({ rotationX: 51, type: "textbox", textBox: { scaleY: 2 } }));
  assert.ok(css.includes("83.7774%") && css.includes("-50%"), css);
});

test("no tilt and harmless axes keep a fast full-face path", () => {
  assert.equal(clip.elementNearClip(face()).status, "full");
  assert.equal(clip.elementNearClip(face({ rotation: 90 })).status, "full");
  assert.equal(clip.elementNearClip(face({ rotationY: 180 })).status, "full");
  assert.equal(clip.elementNearClipCss(face()), undefined);
  assert.equal(clip.elementNearClip(face({ rotationX: 90, width: 240 })).status, "partial");
});
