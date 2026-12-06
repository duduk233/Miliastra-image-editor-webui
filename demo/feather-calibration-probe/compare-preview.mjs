// Compare production coverage at the PNG's registered coordinates, without
// per-edge alignment. Optional simulator checkout also verifies its sampler.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from '../../frontend/node_modules/typescript/lib/typescript.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = name => JSON.parse(fs.readFileSync(path.join(here, name), 'utf8'));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const capture = read('device-20261206-2107.measurements.json'), probe = read('probe.json');
assert.equal(digest(fs.readFileSync(path.join(here, capture.source.filename))), capture.source.sha256);
const moduleUrl = code => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
const moduleFor = name => {
  let js = ts.transpileModule(fs.readFileSync(path.join(here, '../../frontend/src', name + '.ts'), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
  }).outputText;
  js = js.replace(/from "\.\/(\w+)"/g, (_, dependency) => `from ${JSON.stringify(moduleFor(dependency))}`);
  return moduleUrl(js);
};
const { luaMaskOf } = await import(moduleFor('luaMask'));
const { previewCoverage } = await import(moduleFor('maskPreview'));
let simulator;
if (process.argv[2]) simulator = await import(pathToFileURL(path.resolve(process.argv[2], 'studio/play/image-mask.js')).href);
const maskFor = sample => luaMaskOf({ enabled: true, enableSoftEdge: true, width: 160, height: 120,
  softEdgeWidthX: sample.axis === 'x' ? sample.widthParameter : 0,
  softEdgeWidthY: sample.axis === 'y' ? sample.widthParameter : 0 });
let points = 0, beforeSquared = 0, afterSquared = 0, maxError = 0;
for (const p of capture.profiles.filter(p => p.widthParameter >= 4)) {
  const sample = probe.samples.find(s => s.id === p.id), mask = maskFor(sample);
  const simMask = simulator?.imageMaskSpec({ ...mask, kind: 'image', enableMask: true }, { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 });
  for (let i = 0; i < p.alpha.length; i++) {
    const alpha = p.alpha[i];
    if (alpha <= .02 || alpha >= .98) continue;
    const d = p.distancePixels[i] / p.scale;
    const x = p.axis === 0 ? -80 + d : 0, y = p.axis === 1 ? -60 + d : 0;
    const before = Math.max(0, Math.min(1, d / p.widthParameter));
    const after = previewCoverage(x, y, mask, 160, 120);
    if (simulator) assert.ok(Math.abs(simulator.imageMaskCoverage(x, y, simMask) - after) < 1e-12);
    beforeSquared += (before - alpha) ** 2;
    afterSquared += (after - alpha) ** 2;
    maxError = Math.max(maxError, Math.abs(after - alpha));
    points++;
  }
}
const crops = [];
const { scale, offset } = capture.registration;
for (const id of ['X08', 'X16', 'X32', 'B32']) {
  const sample = probe.samples.find(s => s.id === id), mask = maskFor(sample);
  const x0 = Math.floor((sample.bounds[0] - 6) * scale[0] + offset[0]);
  const y0 = Math.floor((sample.center[1] - 24) * scale[1] + offset[1]);
  const width = Math.round(54 * scale[0]), height = Math.round(48 * scale[1]);
  const before = [], after = [];
  for (let py = 0; py < height; py++) for (let px = 0; px < width; px++) {
    const x = (x0 + px + .5 - offset[0]) / scale[0] - sample.center[0];
    const y = (y0 + py + .5 - offset[1]) / scale[1] - sample.center[1];
    before.push(Math.round(255 * Math.max(0, Math.min(1, (80 - Math.abs(x)) / sample.widthParameter))));
    after.push(Math.round(255 * previewCoverage(x, y, mask, 160, 120)));
  }
  crops.push({ id, rectangle: [x0, y0, width, height], background: sample.background, foreground: sample.foreground,
    beforeAlpha: Buffer.from(before).toString('base64'), afterAlpha: Buffer.from(after).toString('base64') });
}

// The FEATHER-01 hierarchy is one mask per content image, so the WebUI's flat
// mask representation can preserve all 21 samples. Text is omitted here.
const nodes = new Map(probe.nodes.map(n => [n.id, n]));
const elements = probe.nodes.filter(n => n.kind === 'image' && !n.mask).map((n, index) => {
  const element = { id: `feather-${index}`, name: n.id, type: 'rectangle', x: n.center[0], y: n.center[1],
    width: n.size[0], height: n.size[1], rotation: 0, color: n.color, opacity: n.alphaByte / 255, zIndex: index };
  const parent = nodes.get(n.parent);
  if (parent?.mask) element.luaMask = luaMaskOf({ enabled: true, enableSoftEdge: true,
    width: parent.size[0], height: parent.size[1], offsetX: parent.center[0] - n.center[0], offsetY: parent.center[1] - n.center[1],
    softEdgeWidthX: parent.feather[0], softEdgeWidthY: parent.feather[1] });
  return element;
});
assert.equal(elements.filter(e => e.luaMask).length, 21);
fs.writeFileSync(path.join(here, 'webui-preview.json'), JSON.stringify({ canvas: { width: 1600, height: 900 }, elements }, null, 2) + '\n');
const result = { source: capture.source.filename, sourceSha256: capture.source.sha256,
  inputSha256: { probe: digest(fs.readFileSync(path.join(here, 'probe.json'))),
    webuiCoverage: digest(fs.readFileSync(path.join(here, '../../frontend/src/maskPreview.ts'))),
    simulatorCoverage: simulator ? digest(fs.readFileSync(path.resolve(process.argv[2], 'studio/play/image-mask.js'))) : null },
  method: 'Production samplers at globally registered original PNG pixel centers; no per-edge recentering; widths >= 4, alpha 2%-98%',
  points, beforeRmse: Math.sqrt(beforeSquared / points), afterRmse: Math.sqrt(afterSquared / points), maxError,
  simulatorSamplerMatches: simulator ? true : null, crops };
assert.ok(result.afterRmse < .015 && result.afterRmse < result.beforeRmse / 5);
fs.writeFileSync(path.join(here, 'preview-fix.json'), JSON.stringify(result, null, 2) + '\n');
if (simulator) {
  const root = path.resolve(process.argv[2]);
  const { importGia, createStudio } = await import(pathToFileURL(path.join(root, 'studio/index.js')).href);
  const { renderEditorPng } = await import(pathToFileURL(path.join(root, 'studio/host-png.js')).href);
  const project = importGia(fs.readFileSync(path.join(here, 'feather-calibration.gia'))).project;
  fs.writeFileSync(path.join(here, 'simulator-fixed.png'), renderEditorPng(createStudio(project).get()).data);
}
console.log(JSON.stringify({ ...result, crops: crops.map(c => c.id) }, null, 2));
