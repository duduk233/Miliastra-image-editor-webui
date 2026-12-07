import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
const js = ts.transpileModule(readFileSync(new URL('../src/luaMask.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext }
}).outputText;
const { luaMaskOf, luaMaskActive, parseLuaMaskPatch, scaleLuaMask, fillActive, fillConfigured, maskPreviewable } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
const asModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const transpile = path => ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext }
}).outputText;
const previewJs = transpile('../src/maskPreview.ts').replace('"./luaMask"', JSON.stringify(asModule(js)))
  .replace('"./rotation"', JSON.stringify(asModule(transpile('../src/rotation.ts'))))
  .replace('"./maskShapes"', JSON.stringify(asModule(transpile('../src/maskShapes.ts'))))
  .replace('"./maskGuides"', JSON.stringify(asModule(transpile('../src/maskGuides.ts'))))
  .replace('"./imageStretch"', JSON.stringify(asModule(transpile('../src/imageStretch.ts'))));
const { createMaskPreview, previewCoverage, previewFeatherWidths, previewMaskSupported, maskPreviewBounds, featherMaskAlpha, fillCoverage } = await import(asModule(previewJs));

test('mask mode changes preserve all raw values; feathering follows the master switch', () => {
  const original = luaMaskOf({ softEdgeWidthX: 13.5, horizontalSoftRange: 81, width: 0 });
  const percent = luaMaskOf({ ...original, softEdgeMode: 'Percentage', enableSoftEdge: true });
  assert.equal(percent.softEdgeWidthX, 13.5);
  assert.equal(percent.horizontalSoftRange, 81);
  assert.equal(percent.width, 0);
  assert.equal(luaMaskActive(percent), false, '羽化未启用蒙版时仅为预览数据');
  assert.equal(luaMaskActive({ ...percent, enabled: true }), true);
  assert.equal(luaMaskActive(original), false);
  assert.equal(scaleLuaMask(percent, 2).softEdgeWidthX, 13.5);
  assert.equal(scaleLuaMask(original, 2).softEdgeWidthX, 27);
  assert.equal(scaleLuaMask(original, 2).height, null);
});

test('mask image defaults to the rectangle and custom IDs survive edits and scaling', () => {
  assert.equal(luaMaskOf().imageId, 100001);
  assert.equal(luaMaskOf({ enabled: true }).imageId, 100001);
  const custom = luaMaskOf({ imageId: 100002, enabled: true, softEdgeMode: 'Percentage' });
  assert.equal(scaleLuaMask(custom, 2).imageId, 100002);
  assert.equal(luaMaskOf({ ...custom, softEdgeMode: 'Pixel' }).imageId, 100002);
  assert.equal(previewMaskSupported(custom), true, 'circle uses geometric contour preview');
  assert.equal(previewMaskSupported({ ...custom, imageId: 106030 }), false, 'custom contour waits for its image');
  assert.equal(previewMaskSupported({ ...custom, imageId: 106030 }, { image: {} }), true);
  assert.equal(previewMaskSupported({ enabled: true }), true, 'legacy settings still preview');
  assert.equal(previewMaskSupported({ ...custom, imageId: 100001 }), true, 'returning to default restores preview');
  for (const imageId of [0, -1, 1.5, NaN, Infinity, true, null, '100002', 2147483648]) {
    assert.throws(() => parseLuaMaskPatch({ imageId }));
  }
  assert.deepEqual(parseLuaMaskPatch({ imageId: 2147483647 }), { imageId: 2147483647 });
});

test('mask patches reject unknown keys, nonfinite values and invalid enums', () => {
  for (const value of [[], true, {width:-1}, {enabled:1}, {offsetY:Infinity},
    {softEdgeMode:'pixel'}, {softEdgeWidthX:'20'}, {constructor:1}]) assert.throws(() => parseLuaMaskPatch(value));
  assert.equal(parseLuaMaskPatch(null), null);
});

test('mask image type keeps legacy defaults and preserves explicit choices independently', () => {
  assert.equal(luaMaskOf().imageType, null);
  assert.equal(luaMaskOf({ imageId: 106030 }).imageType, null);
  const basic = luaMaskOf({ imageId: 106030, imageType: 'basic', width: 220, softEdgeWidthX: 20 });
  const stretch = luaMaskOf({ ...basic, ...parseLuaMaskPatch({ imageType: 'stretch' }) });
  assert.equal(stretch.imageId, 106030);
  assert.equal(stretch.width, 220);
  assert.equal(stretch.softEdgeWidthX, 20);
  assert.equal(scaleLuaMask(stretch, 2).imageType, 'stretch');
  assert.equal(luaMaskOf({ ...stretch, imageId: 100001 }).imageType, 'stretch');
  assert.equal(luaMaskOf({ ...stretch, imageType: null }).imageType, null);
  for (const imageType of ['Basic', 'Stretch', 'auto', '', 0, true, []]) {
    assert.throws(() => parseLuaMaskPatch({ imageType }));
  }
  for (const imageType of ['basic', 'stretch', null]) {
    assert.equal(previewMaskSupported({ enabled: true, imageId: 100001, imageType }), true);
    assert.equal(previewMaskSupported({ enabled: true, imageId: 106030, imageType }), false);
  }
});

test('Pixel preview clips and feathers against the axis-aligned mask, without modifying raw settings', () => {
  const mask = luaMaskOf({ enabled: true, enableSoftEdge: true, softEdgeWidthX: 20, softEdgeWidthY: 10 });
  assert.equal(previewCoverage(0, 0, mask, 100, 60), 1);
  const horizontal = previewCoverage(-40, 0, mask, 100, 60);
  const vertical = previewCoverage(0, 25, mask, 100, 60);
  assert.ok(horizontal > 0 && horizontal < 1);
  assert.equal(previewCoverage(40, 25, mask, 100, 60), horizontal * vertical, 'TORDER-01: independent axis fades multiply at a corner');
  assert.equal(previewCoverage(51, 0, mask, 100, 60), 0);
  assert.equal(previewCoverage(0, 0, mask, 0, 60), 0);
  const offset = { ...mask, offsetX: 20, enableSoftEdge: false };
  assert.equal(previewCoverage(-31, 0, offset, 100, 60), 0);
  assert.equal(previewCoverage(-29, 0, offset, 100, 60), 1);
  assert.equal(previewMaskSupported(mask), true);
  assert.equal(previewMaskSupported({ ...mask, softEdgeMode: 'Percentage' }), true);
  assert.equal(previewMaskSupported({ ...mask, reverseMaskArea: true }), true);
  assert.equal(previewMaskSupported(null), false);
  assert.equal(mask.softEdgeWidthX, 20);
});

test('TORDER-01 Pixel feather stays the same width after parent scaling; Percentage remains relative', () => {
  const mask = luaMaskOf({ enabled: true, enableSoftEdge: true, softEdgeWidthX: 10, softEdgeWidthY: 10 });
  // Row 4C: 120x68 under (1.6,.65), with the same edge transition as row 4A.
  const scale = { x: 1.6, y: .65 };
  const widths = previewFeatherWidths(mask, 120, 68, scale);
  assert.equal(widths.x, 6.25);
  assert.equal(widths.y, 10 / .65);
  for (const distance of [1, 3, 5, 8, 12]) {
    const reference = previewCoverage(60 - distance, 0, mask, 120, 68);
    assert.ok(Math.abs(previewCoverage(60 - distance / 1.6, 0, mask, 120, 68, scale) - reference) < 1e-10);
    assert.ok(Math.abs(previewCoverage(0, 34 - distance / .65, mask, 120, 68, scale) - reference) < 1e-10);
  }
  const percentage = { ...mask, softEdgeMode: 'Percentage' };
  assert.deepEqual(previewFeatherWidths(percentage, 120, 68, scale), previewFeatherWidths(percentage, 120, 68));
  assert.equal(mask.softEdgeWidthX, 10, 'preview compensation does not change saved or exported parameters');
});

test('FEATHER-01 original PNG edges match the Pixel preview at their measured positions', () => {
  const capture = JSON.parse(readFileSync(new URL('../../demo/feather-calibration-probe/device-20261206-2107.measurements.json', import.meta.url), 'utf8'));
  let squaredError = 0, points = 0;
  for (const profile of capture.profiles.filter(p => p.widthParameter >= 4)) {
    const horizontal = profile.axis === 0;
    const mask = luaMaskOf({ enabled: true, enableSoftEdge: true,
      softEdgeWidthX: horizontal ? profile.widthParameter : 0,
      softEdgeWidthY: horizontal ? 0 : profile.widthParameter });
    for (let i = 0; i < profile.alpha.length; i++) {
      const observed = profile.alpha[i];
      if (observed <= .02 || observed >= .98) continue;
      const distance = profile.distancePixels[i] / profile.scale;
      const expected = previewCoverage(horizontal ? -80 + distance : 0, horizontal ? 0 : -60 + distance, mask, 160, 120);
      squaredError += (expected - observed) ** 2;
      points++;
      assert.ok(Math.abs(expected - observed) < .07, `${profile.id} ${profile.side}: ${expected} vs ${observed}`);
    }
    assert.equal(previewCoverage(-81, 0, mask, 160, 120), 0, 'feather never extends outside the mask');
  }
  assert.ok(points > 100);
  assert.ok(Math.sqrt(squaredError / points) < .015, 'compare absolute positions, without recentering each edge');
  const hard = luaMaskOf({ enabled: true, enableSoftEdge: true, softEdgeWidthX: 0, softEdgeWidthY: 0 });
  assert.equal(previewCoverage(-79.999, -59.999, hard, 160, 120), 1);
});

test('FEATHER-02 Pixel raster matches observed rectangle fades through all six hard contours', () => {
  const observed = JSON.parse(readFileSync(new URL('../../demo/contour-feather-probe/observed.json', import.meta.url), 'utf8'));
  // Use the independently observed hard-reference alpha at each point; do not
  // turn the existing geometric proxies into a device expectation.
  const size = 226, solid = new Uint8ClampedArray(size * size);
  for (let y = 1; y < size - 1; y++) solid.fill(255, y * size + 1, (y + 1) * size - 1);
  let squared = 0, count = 0;
  for (const sample of observed.samples) {
    const alpha = featherMaskAlpha(solid, size, size, sample.feather[0] * 2, sample.feather[1] * 2, 'Pixel', 1);
    for (const [x, y, hard, expected] of sample.points) {
      const u = (x + 56) * 2 + .5, v = (y + 56) * 2 + .5;
      const ix = Math.floor(u), iy = Math.floor(v), fx = u - ix, fy = v - iy;
      const at = (x, y) => alpha[y * size + x] / 255;
      const actual = hard * (at(ix, iy) * (1 - fx) * (1 - fy) + at(ix + 1, iy) * fx * (1 - fy)
        + at(ix, iy + 1) * (1 - fx) * fy + at(ix + 1, iy + 1) * fx * fy);
      assert.ok(Math.abs(actual - expected) < .06, `${sample.id} ${x},${y}: ${actual} vs ${expected}`);
      squared += (actual - expected) ** 2; count++;
    }
  }
  assert.ok(count > 400);
  assert.ok(Math.sqrt(squared / count) < .015);
});

test('both feather modes preserve holes and partially transparent pixels inside the rectangle', () => {
  const alpha = new Uint8ClampedArray(20 * 20).fill(255);
  for (let y = 7; y < 13; y++) alpha.fill(0, y * 20 + 7, y * 20 + 13);
  alpha[10 * 20 + 1] = 128;
  const pixel = featherMaskAlpha(alpha, 20, 20, 4, 4, 'Pixel');
  assert.equal(pixel[10 * 20 + 10], 0, 'transparent hole remains empty');
  assert.equal(pixel[10 * 20 + 6], 255, 'the hole boundary does not start a new fade');
  assert.equal(pixel[6 * 20 + 10], 255, 'same rule along the other axis');
  assert.equal(pixel[10 * 20 + 1], 55, 'source alpha multiplies the rectangle fade');
  const percentage = featherMaskAlpha(alpha, 20, 20, 4, 4, 'Percentage');
  assert.equal(percentage[10 * 20 + 10], 0);
  assert.equal(percentage[10 * 20 + 6], 255, 'the hole boundary does not start a new fade');
  assert.equal(percentage[10 * 20 + 1], 41, 'source alpha multiplies the full Percentage ramp');
  assert.deepEqual(featherMaskAlpha(alpha, 20, 20, 0, 0, 'Pixel'), alpha);
  assert.equal(alpha[10 * 20 + 6], 255, 'source is not mutated');
});

test('reversed mask preview clips to the offset mask rectangle', t => {
  const originalDocument = globalThis.document;
  t.after(() => { globalThis.document = originalDocument; });
  let pixels;
  const context = {
    createImageData(width, height) {
      return { width, height, data: new Uint8ClampedArray(width * height * 4) };
    },
    putImageData(image) { pixels = image; }
  };
  globalThis.document = {
    createElement: () => ({ getContext: () => context, toDataURL: () => 'data:,' })
  };

  const element = { width: 100, height: 60, rotation: 0 };
  const mask = luaMaskOf({ enabled: true, reverseMaskArea: true, width: 40, height: 30 });
  function assertEmpty(rotation, patch, message) {
    assert.ok(createMaskPreview({ ...element, rotation }, { ...mask, ...patch }));
    assert.ok(pixels.data.every((channel, index) => index % 4 !== 3 || channel === 0), message);
  }
  for (const rotation of [0, 45, 90]) {
    assertEmpty(rotation, { offsetX: 120 }, `a disjoint mask at ${rotation}° reveals nothing`);
  }
  assertEmpty(0, { width: 0 }, 'a zero-width mask reveals nothing');
  assertEmpty(0, { height: 0 }, 'a zero-height mask reveals nothing');

  let preview = createMaskPreview({ ...element, rotation: 45 }, {
    ...mask, offsetX: 10, offsetY: -5, enableSoftEdge: true, softEdgeWidthX: 10
  });
  assert.ok(preview);
  function alphaAt(x, y) {
    const column = Math.floor((0.5 + x / preview.width) * pixels.width);
    const row = Math.floor((0.5 + y / preview.height) * pixels.height);
    return pixels.data[(row * pixels.width + column) * 4 + 3];
  }
  assert.deepEqual([alphaAt(-12, -5), alphaAt(32, -5), alphaAt(10, -24), alphaAt(10, 12)], [0, 0, 0, 0]);
  assert.equal(alphaAt(10, -5), 0, 'the fully covered center is hidden');
  const featherAlpha = alphaAt(-5, -5);
  assert.ok(featherAlpha > 0 && featherAlpha < 255, 'the feathered edge keeps partial alpha inside the rectangle');

  preview = createMaskPreview(element, { ...mask, enableSoftEdge: true, softEdgeMode: 'Percentage',
    horizontalSoftRange: 100, verticalSoftRange: 0 });
  assert.ok(preview);
  assert.equal(alphaAt(0, 0), 130, 'reversed 100% horizontal fade keeps approximately half the center alpha');
  assert.equal(alphaAt(21, 0), 0, 'the soft reverse mask is still bounded by the rectangle');
});

test('Percentage preview uses the full axis size and separate smooth horizontal and vertical fades', () => {
  const mask = luaMaskOf({ enableSoftEdge: true, softEdgeMode: 'Percentage',
    horizontalSoftRange: 50, verticalSoftRange: 25, softEdgeWidthX: 999, softEdgeWidthY: 888 });
  const widths = previewFeatherWidths(mask, 200, 100);
  assert.deepEqual(widths, { x: 100, y: 25 });
  assert.equal(previewCoverage(50, 0, mask, 200, 100), .5);
  assert.equal(previewCoverage(0, 37.5, mask, 200, 100), .5);
  assert.equal(previewCoverage(50, 37.5, mask, 200, 100), .25, 'the preview multiplies the two axis fades');
  assert.equal(previewCoverage(0, 0, mask, 200, 100), 1);
  assert.equal(previewCoverage(101, 0, mask, 200, 100), 0);
  assert.equal(previewCoverage(100, 0, mask, 400, 200), .5);
  assert.equal(previewCoverage(0, 75, mask, 400, 200), .5);
  assert.equal(previewCoverage(75, 0, mask, 200, 100), .15625, 'a quarter of the ramp is below a linear fade');
  assert.equal(mask.softEdgeWidthX, 999, 'inactive pixel width is preserved');
  assert.equal(mask.softEdgeWidthY, 888);
});

test('Percentage preview handles 0/100, empty masks and out-of-range inputs without altering saved values', () => {
  const mask = luaMaskOf({ enabled: true, enableSoftEdge: true, softEdgeMode: 'Percentage',
    horizontalSoftRange: 100, verticalSoftRange: 0 });
  assert.equal(previewCoverage(0, 49, mask, 200, 100), .5, 'a single 100% axis only reaches half at the center');
  assert.equal(previewCoverage(100, 0, mask, 200, 100), 0);
  assert.equal(previewCoverage(99, 49, { ...mask, horizontalSoftRange: 0 }, 200, 100), 1, '0% is a hard edge');
  assert.equal(previewCoverage(0, 0, mask, 0, 100), 0);
  const outside = { ...mask, horizontalSoftRange: -20, verticalSoftRange: 150 };
  assert.deepEqual(previewFeatherWidths(outside, 200, 100), { x: 0, y: 100 });
  assert.equal(previewCoverage(99, 0, outside, 200, 100), .5);
  assert.equal(outside.horizontalSoftRange, -20);
  assert.equal(outside.verticalSoftRange, 150);
  assert.equal(previewCoverage(99, 49, { ...outside, enableSoftEdge: false }, 200, 100), 1);
  const pixel = { ...outside, softEdgeMode: 'Pixel', softEdgeWidthX: 20 };
  assert.equal(previewCoverage(90, 49, pixel, 200, 100), previewCoverage(90, 49,
    { ...pixel, horizontalSoftRange: 100, verticalSoftRange: 0 }, 200, 100), 'Pixel ignores preserved Percentage ranges');
});

test('preview buffers contain projected/scaled visuals without rotating the mask itself', () => {
  assert.deepEqual(maskPreviewBounds({ width: 100, height: 60, rotation: 90 }),
    { width: 64, height: 104, contentWidth: 100, contentHeight: 60 });
  assert.deepEqual(maskPreviewBounds({ width: 100, height: 60, rotation: 0, type: 'textbox', textBox: { scaleX: 2, scaleY: .5 } }),
    { width: 204, height: 34, contentWidth: 200, contentHeight: 30 });
  const rotated = maskPreviewBounds({ width: 100, height: 100, rotation: 45 });
  assert.ok(rotated.width >= 142 && rotated.height >= 142, 'rotated corners remain inside the visual buffer');
});

test('Percentage contour preview samples rectangle distance without counting raster padding', () => {
  const alpha = new Uint8ClampedArray([
    0, 0, 0, 0, 0,
    0, 255, 255, 255, 0,
    0, 255, 0, 255, 0,
    0, 255, 128, 255, 0,
    0, 0, 0, 0, 0
  ]);
  assert.deepEqual(featherMaskAlpha(alpha, 5, 5, 0, 0), alpha);
  const horizontal = featherMaskAlpha(alpha, 5, 5, 2, 0, 'Percentage', 1);
  assert.equal(horizontal[12], 0, 'hole never filled');
  assert.equal(horizontal[11], 40, 'left sample is half a pixel inside the rectangle');
  assert.equal(horizontal[7], 215, 'the middle column is 1.5 pixels inside');
  assert.equal(horizontal[17], 108, 'the same column multiplies partial source alpha');
  const vertical = featherMaskAlpha(alpha, 5, 5, 0, 2, 'Percentage', 1);
  assert.equal(vertical[7], 40);
  assert.equal(vertical[11], 215);
  const both = featherMaskAlpha(alpha, 5, 5, 2, 2, 'Percentage', 1);
  assert.equal(both[11], 34);
  assert.equal(alpha[11], 255, 'source was not mutated');
});

test('progress fill activates only with the mask master switch and a concrete shape', () => {
  assert.equal(fillActive(null), false);
  assert.equal(fillActive(luaMaskOf()), false);
  assert.equal(fillActive(luaMaskOf({ enableFill: true })), false, '未启用蒙版时填充仅为预览数据');
  assert.equal(fillActive(luaMaskOf({ enabled: true, enableFill: true })), true);
  assert.equal(fillActive(luaMaskOf({ enableFill: false, fillType: 'radial360' })), false);
  assert.equal(fillActive(luaMaskOf({ enableFill: true, fillType: 'unused' })), false);
  assert.equal(fillConfigured(luaMaskOf({ enableFill: true })), true, '配置层仍记录填充');
  assert.equal(luaMaskActive(luaMaskOf({ enableFill: true })), false, 'fill-only 不再打开导出门控');
  assert.equal(luaMaskActive(luaMaskOf({ enableSoftEdge: true })), false, '羽化未启用蒙版时同样仅为预览数据');
  assert.equal(luaMaskActive(luaMaskOf({ enabled: true })), true);
  assert.equal(maskPreviewable(luaMaskOf({ enableFill: true })), true, '配置偏离默认时进入编辑预览');
  assert.equal(maskPreviewable(luaMaskOf()), false, '全默认配置不进入编辑预览');
  assert.equal(scaleLuaMask(luaMaskOf({ enableFill: true, fillAmount: .71 }), 2).fillAmount, .71, 'ratio is not scaled');
  assert.equal(parseLuaMaskPatch({ fillAmount: .71 }).fillAmount, .71);
  for (const fillAmount of [-0.01, 1.01, Infinity, NaN, '0.5', true]) {
    assert.throws(() => parseLuaMaskPatch({ fillAmount }));
  }
  for (const patch of [{ fillType: 'radial45' }, { fillHorizontalType: 'top' },
    { fillVerticalType: 'left' }, { fillRadial90Type: 'center' }, { fillRadialType: 'center' }, { enableFill: 1 }]) {
    assert.throws(() => parseLuaMaskPatch(patch));
  }
  assert.equal(previewMaskSupported({ enabled: true, enableFill: true }, null), true, 'active fill needs no mask image');
});

test('horizontal and vertical fill coverage follow direction and clamp the amount', () => {
  const left = luaMaskOf({ enabled: true, enableFill: true, fillType: 'horizontal', fillHorizontalType: 'left', fillAmount: .25 });
  assert.equal(fillCoverage(-50, 0, left, 100, 60), 1);
  assert.equal(fillCoverage(-26, 0, left, 100, 60), 1);
  assert.equal(fillCoverage(-24, 0, left, 100, 60), 0);
  assert.equal(fillCoverage(49, 0, left, 100, 60), 0);
  const right = { ...left, fillHorizontalType: 'right' };
  assert.equal(fillCoverage(49, 0, right, 100, 60), 1);
  assert.equal(fillCoverage(-49, 0, right, 100, 60), 0);
  const top = luaMaskOf({ enabled: true, enableFill: true, fillType: 'vertical', fillVerticalType: 'top', fillAmount: .5 });
  assert.equal(fillCoverage(0, -29, top, 100, 60), 1);
  assert.equal(fillCoverage(0, -1, top, 100, 60), 1);
  assert.equal(fillCoverage(0, 1, top, 100, 60), 0);
  const bottom = { ...top, fillVerticalType: 'bottom' };
  assert.equal(fillCoverage(0, 29, bottom, 100, 60), 1);
  assert.equal(fillCoverage(0, -29, bottom, 100, 60), 0);
  assert.equal(fillCoverage(0, 0, { ...left, fillAmount: 0 }, 100, 60), 0);
  assert.equal(fillCoverage(0, 0, { ...left, fillAmount: 1 }, 100, 60), 1);
  assert.equal(fillCoverage(0, 0, { ...left, fillAmount: 5 }, 100, 60), 1, 'preview clamps oversized amounts');
  assert.equal(fillCoverage(0, 0, { ...left, fillAmount: -5 }, 100, 60), 0);
  assert.equal(fillCoverage(0, 0, luaMaskOf(), 100, 60), 1, 'inactive fill covers everything');
});

test('radial fill coverage sweeps clockwise from the selected origin', () => {
  const quarter = luaMaskOf({ enabled: true, enableFill: true, fillType: 'radial90', fillRadial90Type: 'bottomLeft', fillAmount: 1 });
  assert.equal(fillCoverage(-49, 29, quarter, 100, 60), 1, 'near the corner');
  assert.equal(fillCoverage(49, -29, quarter, 100, 60), 1, 'far corner still inside a 90° wedge');
  assert.equal(fillCoverage(49, 29, quarter, 100, 60), 1, 'clockwise edge at 90°');
  const half = { ...quarter, fillAmount: .5 };
  assert.equal(fillCoverage(-49, -29, half, 100, 60), 1);
  assert.equal(fillCoverage(49, -29, half, 100, 60), 0, 'outside the diagonal in normalized image coordinates');
  const otherCorner = { ...quarter, fillRadial90Type: 'topRight', fillAmount: .5 };
  assert.equal(fillCoverage(49, -29, otherCorner, 100, 60), 1);
  assert.equal(fillCoverage(-49, 29, otherCorner, 100, 60), 0);
  const radial180 = luaMaskOf({ enabled: true, enableFill: true, fillType: 'radial180', fillRadialType: 'top', fillAmount: .5 });
  // Start 90° (right) and sweep 90° clockwise: the right half is filled.
  assert.equal(fillCoverage(40, 0, radial180, 100, 60), 1);
  assert.equal(fillCoverage(-40, 0, radial180, 100, 60), 0);
  assert.equal(fillCoverage(0, 0, radial180, 100, 60), 1, 'center is the origin');
  const radial360 = luaMaskOf({ enabled: true, enableFill: true, fillType: 'radial360', fillRadialType: 'top', fillAmount: .25 });
  assert.equal(fillCoverage(0, -40, radial360, 100, 60), 1);
  assert.equal(fillCoverage(40, 40, radial360, 100, 60), 0, '135° is outside a 90° sweep');
  assert.equal(fillCoverage(40, 40, { ...radial360, fillAmount: 1 }, 100, 60), 1);
});

test('Radial90 half fill stretches its diagonal with the image for every origin', () => {
  const samples = [[.2, .2], [.8, .2], [.2, .8], [.8, .8], [.45, .5]];
  // Corner diagonals in the unit square: u+v<=1, v<=u, u+v>=1, v>=u.
  const cases = {
    bottomLeft: [1, 1, 1, 0, 1], topLeft: [1, 1, 0, 1, 0],
    topRight: [0, 1, 1, 1, 0], bottomRight: [1, 0, 1, 1, 1]
  };
  for (const [fillRadial90Type, expected] of Object.entries(cases)) {
    const mask = luaMaskOf({ enabled: true, enableFill: true, fillType: 'radial90', fillRadial90Type, fillAmount: .5 });
    for (const [w, h] of [[140, 140], [200, 140], [140, 200], [800, 40]]) {
      assert.deepEqual(samples.map(([u, v]) => fillCoverage((u - .5) * w, (v - .5) * h, mask, w, h)), expected,
        `${fillRadial90Type} ${w}x${h}`);
    }
  }
});

test('fill endpoints include no start line at zero and no seam at full progress', () => {
  for (const fillType of ['horizontal', 'vertical', 'radial90', 'radial180', 'radial360']) {
    const mask = luaMaskOf({ enabled: true, enableFill: true, fillType });
    for (const x of [-100, 0, 100]) for (const y of [-70, 0, 70]) {
      assert.equal(fillCoverage(x, y, { ...mask, fillAmount: 0 }, 200, 140), 0, `${fillType} zero`);
      assert.equal(fillCoverage(x, y, { ...mask, fillAmount: 1 }, 200, 140), 1, `${fillType} full`);
    }
    for (const [w, h] of [[0, 140], [200, 0]]) {
      assert.equal(fillCoverage(0, 0, { ...mask, fillAmount: 1 }, w, h), 0, `${fillType} empty size`);
    }
  }
});

test('all radial preview modes preserve coverage under nonuniform image sizing', () => {
  for (const fillType of ['radial90', 'radial180', 'radial360']) {
    const origins = fillType === 'radial90' ? ['bottomLeft', 'topLeft', 'topRight', 'bottomRight'] : ['bottom', 'left', 'top', 'right'];
    for (const origin of origins) for (const fillAmount of [.13, .25, .37, .5, .73, .99]) {
      const mask = luaMaskOf({ enabled: true, enableFill: true, fillType, fillAmount,
        [fillType === 'radial90' ? 'fillRadial90Type' : 'fillRadialType']: origin });
      for (const u of [.07, .31, .59, .93]) for (const v of [.11, .27, .63, .89]) {
        const expected = fillCoverage(u - .5, v - .5, mask, 1, 1);
        assert.equal(fillCoverage((u - .5) * 260, (v - .5) * 70, mask, 260, 70), expected);
      }
    }
  }
});

test('raster preview fills in image coordinates while the mask stays in artwork coordinates', t => {
  const originalDocument = globalThis.document;
  t.after(() => { globalThis.document = originalDocument; });
  let pixels;
  const context = {
    createImageData(width, height) { return { width, height, data: new Uint8ClampedArray(width * height * 4) }; },
    putImageData(image) { pixels = image; }
  };
  globalThis.document = { createElement: () => ({ getContext: () => context, toDataURL: () => 'data:,' }) };
  const mask = luaMaskOf({ enabled: true, enableFill: true, fillType: 'radial90', fillAmount: .5 });
  const alphaAt = (preview, x, y) => {
    const px = Math.floor((.5 + x / preview.width) * pixels.width);
    const py = Math.floor((.5 + y / preview.height) * pixels.height);
    return pixels.data[(py * pixels.width + px) * 4 + 3];
  };
  // The known included/excluded points (-30, 0)/(30, 0) are moved by each
  // single-axis projection. These expectations do not use rotationMatrix.
  for (const [pose, inside, outside] of [
    [{ rotation: 0 }, [-30, 0], [30, 0]],
    [{ rotation: 90 }, [0, 30], [0, -30]],
    [{ rotation: 180 }, [30, 0], [-30, 0]],
    [{ rotation: 0, rotationX: 60 }, [-30, 0], [30, 0]],
    [{ rotation: 0, rotationY: 60 }, [-15, 0], [15, 0]],
    [{ rotation: 0, rotationY: 120 }, [15, 0], [-15, 0]],
  ]) {
    const preview = createMaskPreview({ width: 200, height: 140, ...pose }, mask);
    assert.equal(alphaAt(preview, ...inside), 255, JSON.stringify(pose));
    assert.equal(alphaAt(preview, ...outside), 0, JSON.stringify(pose));
  }
  const preview = createMaskPreview({ width: 200, height: 140, rotation: 90 }, {
    ...mask, width: 60, height: 100, offsetY: 40
  });
  assert.equal(alphaAt(preview, 0, 70), 255, 'rotated filled point remains inside the fixed mask');
  assert.equal(alphaAt(preview, -50, 10), 0, 'filled point outside the mask is still clipped');
});
