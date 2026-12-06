// Compare the actual WebUI mask raster and simulator sampler against original
// PNG pixels. The old GIA render is frozen; no per-shape recentering or fitting.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from '../../frontend/node_modules/typescript/lib/typescript.js';

if (!process.argv[2]) throw new Error('Usage: node compare-preview.mjs <simulator checkout>');
const here = path.dirname(fileURLToPath(import.meta.url)), simulator = path.resolve(process.argv[2]);
const read = name => JSON.parse(fs.readFileSync(path.join(here, name), 'utf8'));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const probe = read('probe.json'), capture = read('device-20261206-2108.measurements.json');
const source = fs.readFileSync(path.join(here, capture.source.filename));
assert.equal(digest(source), capture.source.sha256);
const beforeBytes = fs.readFileSync(path.join(here, 'simulator-import.png'));
assert.equal(digest(beforeBytes), read('verification.json').simulatorPreview.sha256, 'pre-fix baseline must stay unchanged');
const { createCanvas, loadImage } = createRequire(path.join(simulator, 'studio/package.json'))('@napi-rs/canvas');
globalThis.document = { createElement: tag => {
  assert.equal(tag, 'canvas');
  const canvas = createCanvas(1, 1), getContext = canvas.getContext.bind(canvas);
  canvas.getContext = (...args) => {
    const ctx = getContext(...args);
    if (ctx && !ctx.browserPutImageData) {
      // The installed native Canvas applies the CTM to nonempty putImageData
      // pixels. Browsers ignore that transform. Emulate browser semantics here;
      // otherwise this analysis would invent a one-texel WebUI displacement.
      const put = ctx.putImageData.bind(ctx);
      ctx.putImageData = (...values) => { ctx.save(); ctx.resetTransform(); put(...values); ctx.restore(); };
      ctx.browserPutImageData = true;
    }
    return ctx;
  };
  return canvas;
} };
const moduleFor = name => {
  let js = ts.transpileModule(fs.readFileSync(path.join(here, '../../frontend/src', name + '.ts'), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
  }).outputText;
  js = js.replace(/from "\.\/(\w+)"/g, (_, dependency) => `from ${JSON.stringify(moduleFor(dependency))}`);
  return `data:text/javascript;base64,${Buffer.from(js).toString('base64')}`;
};
const { luaMaskOf } = await import(moduleFor('luaMask'));
const { createMaskPreview, featherMaskAlpha } = await import(moduleFor('maskPreview'));
const { createMaskSampler, imageMaskSpec } = await import(pathToFileURL(path.join(simulator, 'studio/play/image-mask.js')).href);
const simRaster = await import(pathToFileURL(path.join(simulator, 'studio/play/image-mask-raster.js')).href);
// Check both raster algorithms, including padding, alpha, holes and both modes.
const synthetic = Uint8ClampedArray.from({ length: 17 * 13 }, (_, i) => i % 7 ? i * 43 % 256 : 0);
for (const mode of ['Pixel', 'Percentage']) for (const widths of [[0, 0], [4, 0], [0, 4], [4, 4]]) {
  assert.deepEqual(featherMaskAlpha(synthetic, 17, 13, ...widths, mode, 1), simRaster.featherMaskAlpha(synthetic, 17, 13, ...widths, mode, 1));
}
const rgbaFor = async bytes => {
  const image = await loadImage(bytes), canvas = createCanvas(image.width, image.height);
  canvas.getContext('2d').drawImage(image, 0, 0);
  return { canvas, width: image.width, height: image.height, data: canvas.getContext('2d').getImageData(0, 0, image.width, image.height).data };
};
const device = await rgbaFor(source), before = await rgbaFor(beforeBytes);
const bilinear = (image, x, y, channel) => {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const at = (x, y) => x < 0 || y < 0 || x >= image.width || y >= image.height ? 0 : image.data[(y * image.width + x) * 4 + channel];
  return at(ix, iy) * (1 - fx) * (1 - fy) + at(ix + 1, iy) * fx * (1 - fy)
    + at(ix, iy + 1) * (1 - fx) * fy + at(ix + 1, iy + 1) * fx * fy;
};
const { scale, offset } = capture.registration, cal = capture.calibration;
const delta = cal.foreground.map((v, i) => v - cal.background[i]), norm = delta.reduce((sum, v) => sum + v * v, 0);
const interpolate = (x, knots, values) => {
  if (x <= knots[0]) return values[0];
  for (let i = 1; i < knots.length; i++) if (x <= knots[i]) {
    const t = (x - knots[i - 1]) / (knots[i] - knots[i - 1]);
    return values[i - 1] * (1 - t) + values[i] * t;
  }
  return values.at(-1);
};
const projected = rgb => rgb.reduce((sum, v, i) => sum + (v - cal.background[i]) * delta[i], 0) / norm;
const alphaFor = rgb => interpolate(projected(rgb), cal.knots, cal.knownAlpha);
const displayRgb = alpha => [0, 1, 2].map(c => Math.round(interpolate(alpha, cal.knownAlpha, cal.swatches.map(s => s.rgb[c]))));
const stats = () => ({ count: 0, beforeSquared: 0, webuiSquared: 0, simulatorSquared: 0, maxPreviewDifference: 0 });
const add = (s, observed, old, webui, sim) => {
  s.count++; s.beforeSquared += (old - observed) ** 2;
  s.webuiSquared += (webui - observed) ** 2; s.simulatorSquared += (sim - observed) ** 2;
  s.maxPreviewDifference = Math.max(s.maxPreviewDifference, Math.abs(webui - sim));
};
const finish = s => ({ count: s.count, beforeRmse: Math.sqrt(s.beforeSquared / s.count),
  webuiRmse: Math.sqrt(s.webuiSquared / s.count), simulatorRmse: Math.sqrt(s.simulatorSquared / s.count), maxPreviewDifference: s.maxPreviewDifference });
const all = stats(), stable = stats(), results = [], crops = new Map();
for (const sample of capture.samples) {
  const mask = luaMaskOf({ enabled: true, enableSoftEdge: sample.enabled, imageId: sample.imageId,
    width: 112, height: 112, softEdgeWidthX: sample.feather[0], softEdgeWidthY: sample.feather[1], softEdgeMode: 'Pixel' });
  const preview = createMaskPreview({ width: 152, height: 152, rotation: 0 }, mask);
  const raster = await rgbaFor(preview.image.slice(5, -2));
  const webui = (x, y) => bilinear(raster, (x / preview.width + .5) * raster.width - .5,
    (y / preview.height + .5) * raster.height - .5, 3) / 255;
  const sampler = createMaskSampler(imageMaskSpec({ ...mask, kind: 'image', enableMask: true },
    { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }), createCanvas);
  const sim = (x, y) => sampler(x, -y);
  const old = (x, y) => projected([0, 1, 2].map(c => bilinear(before, sample.center[0] + x - .5, sample.center[1] + y - .5, c)));
  const [left, top, width, height] = sample.crop;
  const outputs = ['before', 'webui', 'simulator'].map(() => createCanvas(width, height));
  const images = outputs.map(canvas => canvas.getContext('2d').createImageData(width, height));
  const perSample = stats();
  for (let py = 0; py < height; py++) for (let px = 0; px < width; px++) {
    const x = (left + px + .5 - offset[0]) / scale[0] - sample.center[0];
    const y = (top + py + .5 - offset[1]) / scale[1] - sample.center[1];
    const i = ((top + py) * device.width + left + px) * 4;
    const observed = alphaFor([...device.data.slice(i, i + 3)]);
    const values = [old(x, y), webui(x, y), sim(x, y)];
    // Count the union of visible pixels, so neither empty corners nor the ring
    // hole inflate the apparent improvement. Keep contour mismatches included.
    if (Math.max(observed, ...values) > .02) {
      add(perSample, observed, ...values);
      if (sample.enabled && sample.imageId !== 100001) add(all, observed, ...values);
    }
    for (let c = 0; c < 3; c++) {
      const rgb = displayRgb(values[c]), index = (py * width + px) * 4;
      images[c].data.set([...rgb, 255], index);
    }
  }
  outputs.forEach((canvas, i) => canvas.getContext('2d').putImageData(images[i], 0, 0));
  const sourceCrop = createCanvas(width, height);
  sourceCrop.getContext('2d').drawImage(device.canvas, left, top, width, height, 0, 0, width, height);
  crops.set(sample.id, [outputs[0], sourceCrop, outputs[1], outputs[2]]);
  const selected = sample.points.filter(p => p.stableHardReference);
  for (const p of selected) if (sample.enabled && sample.imageId !== 100001) add(stable, p.alpha, old(...p.local), webui(...p.local), sim(...p.local));
  results.push({ id: sample.id, ...finish(perSample) });
}

const picture = createCanvas(1110, 1290), ctx = picture.getContext('2d');
ctx.fillStyle = '#101b2b'; ctx.fillRect(0, 0, picture.width, picture.height);
ctx.fillStyle = '#edf3fb'; ctx.font = 'bold 28px "Microsoft YaHei"';
ctx.fillText('FEATHER-02  Pixel 羽化对照  X=16 / Y=16', 28, 44);
ctx.font = '17px "Microsoft YaHei"';
ctx.fillText('同一全局位置对齐；原图直接裁切。基础轮廓及抗锯齿仍有少量差异。', 28, 76);
for (const [i, title] of ['旧预览', '原始 PNG', 'WebUI 修正', '模拟器修正'].entries()) ctx.fillText(title, 180 + i * 235, 116);
for (const [row, [id, label]] of [['B5', '圆形'], ['C5', '三角形'], ['D5', '四角星'], ['E5', '五角星'], ['F5', '圆环']].entries()) {
  const y = 136 + row * 224;
  ctx.fillText(id, 28, y + 94); ctx.fillText(label, 28, y + 122);
  crops.get(id).forEach((canvas, i) => ctx.drawImage(canvas, 150 + i * 235, y));
}
fs.writeFileSync(path.join(here, 'preview-comparison.png'), picture.toBuffer('image/png'));

const nodes = new Map(probe.nodes.map(n => [n.id, n]));
const elements = probe.nodes.filter(n => n.kind === 'image' && !n.mask).map((n, index) => {
  const element = { id: `contour-${index}`, name: n.id, type: 'rectangle', x: n.center[0], y: n.center[1],
    width: n.size[0], height: n.size[1], rotation: 0, color: n.color, opacity: n.alphaByte / 255, zIndex: index };
  const parent = nodes.get(n.parent);
  if (parent?.mask) element.luaMask = luaMaskOf({ enabled: true, enableSoftEdge: parent.enableSoftEdge,
    imageId: parent.asset, imageType: 'basic', width: parent.size[0], height: parent.size[1],
    softEdgeWidthX: parent.feather[0], softEdgeWidthY: parent.feather[1], softEdgeMode: 'Pixel' });
  return element;
});
assert.equal(elements.filter(e => e.luaMask).length, 30);
fs.writeFileSync(path.join(here, 'webui-preview.json'), JSON.stringify({ canvas: { width: 1600, height: 900 }, elements }, null, 2) + '\n');
const result = { source: capture.source.filename, sourceSha256: capture.source.sha256,
  baselineSha256: digest(beforeBytes),
  inputSha256: Object.fromEntries(['frontend/src/maskPreview.ts', 'frontend/src/maskShapes.ts'].map(name => [name, digest(fs.readFileSync(path.join(here, '../..', name)))])),
  simulatorInputSha256: Object.fromEntries(['studio/play/image-mask.js', 'studio/play/image-mask-raster.js', 'studio/assets/primitives.js'].map(name => [name, digest(fs.readFileSync(path.join(simulator, name)))])),
  method: 'Actual WebUI raster and simulator sampler at globally registered original PNG pixel centers; no per-shape alignment or fit. Frozen pre-fix GIA render bilinearly sampled at those positions.',
  wholeVisibleShape: finish(all), stableObservedPoints: finish(stable), samples: results,
  limits: 'Visible-shape metrics include geometric proxy and antialiasing errors. Stable points exclude mixed hard-reference boundaries. Custom images and Percentage are not validated by this capture.' };
fs.writeFileSync(path.join(here, 'preview-fix.json'), JSON.stringify(result, null, 2) + '\n');
assert.ok(result.wholeVisibleShape.webuiRmse < result.wholeVisibleShape.beforeRmse / 2);
assert.ok(result.stableObservedPoints.webuiRmse < .035);
console.log(JSON.stringify(result, null, 2));
