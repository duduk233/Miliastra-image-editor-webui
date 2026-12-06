// Decode the actual deliverable with independent tools. External checkouts are
// read-only inputs; neither is required to build the GIA itself.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from '../../frontend/node_modules/typescript/lib/typescript.js';

if (!process.argv[2] || !process.argv[3]) throw new Error('Usage: node verify.mjs <ugc-tool checkout> <simulator checkout>');
const here = path.dirname(fileURLToPath(import.meta.url));
const ugc = path.resolve(process.argv[2]), simulator = path.resolve(process.argv[3]);
const fixture = JSON.parse(fs.readFileSync(path.join(here, 'probe.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(here, 'manifest.json'), 'utf8'));
const bytes = fs.readFileSync(path.join(here, manifest.filename));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
assert.equal(digest(bytes), manifest.sha256);
assert.equal(bytes.readUInt32BE(0), bytes.length - 4);
assert.equal(bytes.readUInt32BE(16), bytes.length - 24);
assert.equal(bytes.readUInt32BE(bytes.length - 4), 0x679);

const codecPath = path.join(ugc, 'vendor/genshin-impact-ugc-file-converter-web/dist/index.js');
const { decode, encode } = await import(pathToFileURL(codecPath).href);
const importerSource = fs.readFileSync(path.join(ugc, 'src/views/ClientUIAnimationEditor/giaImporter.ts'), 'utf8');
const importerJs = ts.transpileModule(importerSource, { compilerOptions: {
  target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext,
}}).outputText.replace(/import \{ t \} from [^;]+;/, 'const t = key => key;')
  .replace('"genshin-impact-ugc-file-converter-web"', JSON.stringify(pathToFileURL(codecPath).href));
const { readGiaControls } = await import(`data:text/javascript;base64,${Buffer.from(importerJs).toString('base64')}`);
const doc = decode(bytes, { type: 'gia' });
const imported = readGiaControls(doc.json, 0);
assert.equal(imported.assetKind, 'controlTemplate');
assert.equal(imported.controls.length, fixture.nodes.length);
const list = value => value === undefined ? [] : Array.isArray(value) ? value : [value];
const units = value => [value.json['1'], ...list(value.json['2'])];
const component = (unit, tag, bodyTag = tag + 1) => list(unit['19']['1']['505'])
  .find(part => String(tag) in part)?.['503']?.[String(bodyTag)];
const rawByGuid = new Map(units(doc).map(unit => [unit['1']['4'], unit]));
const native = new Map(imported.controls.map(n => [n.name, n]));
const original = new Map(fixture.nodes.map(n => [n.id, n]));
const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-5, `${label}: ${actual} != ${expected}`);
const color = n => (n.alphaByte * 2 ** 24 + parseInt(n.color.slice(1), 16)) >>> 0;
let masks = 0, texts = 0, explicitZeroAxes = 0;
for (const n of fixture.nodes) {
  const actual = native.get(n.id);
  assert.ok(actual, n.id);
  assert.equal(actual.type, n.kind, n.id);
  assert.equal(actual.parentSourceNodeIndex, n.parent ? native.get(n.parent).sourceNodeIndex : null, n.id);
  const parent = original.get(n.parent) ?? n;
  for (const [key, value] of Object.entries({
    sizeDeltaX: n.size[0], sizeDeltaY: n.size[1],
    anchoredPositionX: n.center[0] - parent.center[0], anchoredPositionY: parent.center[1] - n.center[1],
    scaleX: 1, scaleY: 1, scaleZ: 1, rotationX: 0, rotationY: 0, rotationZ: 0, pivotX: .5, pivotY: .5,
  })) near(actual.layout[key], value, `${n.id}.${key}`);
  const unit = rawByGuid.get(actual.sourceNodeIndex);
  assert.equal(unit['5'], n.parent ? 15 : 70);
  if (n.kind === 'image') {
    const slot = component(unit, 83), config = component(unit, 84);
    assert.equal(Number(slot['502']) >>> 0, color(n), `${n.id}: raw ARGB, including zero`);
    assert.equal(slot['503'], 100001);
    assert.equal(slot['504'] ?? 0, 0, `${n.id}: Basic`);
    assert.equal(config['514'] ?? 0, 0, `${n.id}: fill disabled`);
    assert.equal(config['516'] ?? 0, 0, `${n.id}: reverse disabled`);
    assert.equal(actual.properties.enableMask, Boolean(n.mask));
    assert.equal(actual.properties.enableSoftEdge, Boolean(n.mask));
    if (n.mask) {
      masks++;
      assert.equal(config['510'], 1, `${n.id}: Pixel`);
      for (const [axis, key] of ['501', '502'].entries()) {
        assert.ok(Object.hasOwn(config['511'], key), `${n.id}: explicit width component ${key}`);
        near(config['511'][key], n.feather[axis], `${n.id}: wire width ${axis}`);
        if (n.feather[axis] === 0) explicitZeroAxes++;
      }
      near(actual.properties.softEdgeWidthX, n.feather[0], `${n.id}: importer x`);
      near(actual.properties.softEdgeWidthY, n.feather[1], `${n.id}: importer y`);
      near(config['512'], 85, `${n.id}: range x`);
      near(config['513'], 85, `${n.id}: range y`);
      assert.equal(n.alphaByte, 0);
    }
  } else if (n.kind === 'text') {
    texts++;
    const config = component(unit, 74);
    assert.equal(actual.properties.text, n.text);
    assert.equal(config['502'], 1, `${n.id}: adaptive text`);
    assert.equal(config['513'], n.minimumFontSize);
    assert.ok(config['513'] < config['512']);
    assert.ok(n.size[1] >= n.fontSize + 20);
  }
}
assert.equal(masks, 21);
assert.equal(explicitZeroAxes, 24);
for (const platform of [1, 2, 3]) assert.deepEqual(readGiaControls(doc.json, platform).controls.map(n => n.layout), imported.controls.map(n => n.layout));

function canonicalStrings(document) {
  const types = new Map(document.dtype_csv.split(/\r?\n/).map(line => { const [p, , type] = line.split(','); return [p, type]; }));
  function visit(owner, prefix = '') {
    for (const [key, value] of Object.entries(owner)) {
      const field = prefix ? `${prefix}/${key}` : key;
      const convert = item => {
        if (types.get(field) === 'string' && typeof item === 'string' && item.startsWith('base64:')) return `string:${Buffer.from(item.slice(7), 'base64').toString('utf8')}`;
        if (item && typeof item === 'object') visit(item, field);
        return item;
      };
      owner[key] = Array.isArray(value) ? value.map(convert) : convert(value);
    }
  }
  visit(document.json); return document;
}
canonicalStrings(doc);
const roundtrip = canonicalStrings(decode(encode(doc, { type: 'gia' }), { type: 'gia' }));
assert.deepEqual(roundtrip.json, doc.json);
assert.deepEqual(readGiaControls(roundtrip.json, 0).controls, imported.controls);

const fromSimulator = file => import(pathToFileURL(path.join(simulator, file)).href);
const { importGia, createStudio } = await fromSimulator('studio/index.js');
const { renderEditorPng } = await fromSimulator('studio/host-png.js');
const secondImport = importGia(bytes);
const project = secondImport.project;
const simNodes = new Map();
const walk = n => { if (n.kind !== 'server-container') simNodes.set(n.name, n); for (const child of n.children || []) walk(child); };
walk(project.root);
assert.equal(simNodes.size, fixture.nodes.length);
for (const n of fixture.nodes) {
  const actual = simNodes.get(n.id);
  assert.ok(actual, n.id);
  assert.equal(actual.kind, n.kind === 'text' ? 'textbox' : n.kind);
  assert.equal(actual.scriptMappingIds.length, 0);
  const origin = original.get(n.parent)?.center ?? n.center;
  for (const transform of Object.values(actual.transformByPlatform)) {
    assert.deepEqual(transform.scale, { x: 1, y: 1, z: 1 });
    assert.deepEqual(transform.rotation, { x: 0, y: 0, z: 0 });
    assert.deepEqual(transform.size, { x: n.size[0], y: n.size[1] });
    assert.deepEqual(transform.offset, { x: n.center[0] - origin[0], y: origin[1] - n.center[1] });
  }
  if (n.kind === 'image') {
    assert.equal(actual.imageColor >>> 0, color(n), `${n.id}: simulator ARGB`);
    assert.equal(actual.imageId, 100001);
    assert.equal(actual.imageType, 'Basic');
    assert.equal(actual.enableFill, false);
    assert.equal(actual.enableMask, Boolean(n.mask));
    if (n.mask) {
      assert.equal(actual.enableSoftEdge, true);
      assert.equal(actual.softEdgeMode, 'Pixel');
      assert.deepEqual([actual.softEdgeWidthX, actual.softEdgeWidthY], n.feather, `${n.id}: preserve zero axes`);
      assert.deepEqual([actual.horizontalSoftRange, actual.verticalSoftRange], [85, 85]);
      assert.equal(actual.children.length, 1);
    }
  }
}
const studio = createStudio(project), snapshot = studio.get();
assert.deepEqual([snapshot.canvas.width, snapshot.canvas.height], fixture.canvas);
assert.equal(snapshot.boxes.length, fixture.nodes.length);
const png = renderEditorPng(snapshot);
// Keep the original linear PNG as the measurement pipeline's frozen control.
fs.writeFileSync(path.join(here, 'simulator-fixed.png'), png.data);

// Check observable, independently specified calibration pixels and mask isolation.
const { createCanvas, loadImage } = createRequire(path.join(simulator, 'studio/package.json'))('@napi-rs/canvas');
const ctx = createCanvas(1600, 900).getContext('2d');
ctx.drawImage(await loadImage(png.data), 0, 0);
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
let pixelChecks = 0, maxChannelError = 0;
function checkPixel(x, y, expected, label) {
  const pixel = [...ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data];
  assert.equal(pixel[3], 255, label);
  for (let i = 0; i < 3; i++) {
    const error = Math.abs(pixel[i] - expected[i]);
    maxChannelError = Math.max(maxChannelError, error);
    assert.ok(error <= 2, `${label}: ${pixel} vs ${expected}`);
  }
  pixelChecks++;
}
for (const swatch of fixture.calibrations) {
  const bg = rgb(swatch.background), fg = rgb(swatch.foreground);
  checkPixel(...swatch.center, bg.map((v, i) => Math.round(v + (fg[i] - v) * swatch.alpha)), swatch.id);
}
for (const sample of fixture.samples) {
  const [x, y] = sample.center, [left, top, right, bottom] = sample.bounds;
  checkPixel(x, y, rgb(sample.foreground), sample.id + ' opaque center');
  if (sample.axis === 'x') {
    checkPixel(x, top + 1, rgb(sample.foreground), sample.id + ' unfeathered y');
    checkPixel(left - 4, y, rgb(sample.background), sample.id + ' outside mask');
  } else {
    checkPixel(left + 1, y, rgb(sample.foreground), sample.id + ' unfeathered x');
    checkPixel(x, top - 4, rgb(sample.background), sample.id + ' outside mask');
  }
}
for (const mark of fixture.fiducials) checkPixel(...mark.center, [255, 255, 255], mark.id);
const git = directory => ({ commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: directory, encoding: 'utf8' }).trim(),
  dirty: Boolean(execFileSync('git', ['status', '--porcelain'], { cwd: directory, encoding: 'utf8' }).trim()) });
const report = { id: fixture.id, date: '2026-12-06', filename: manifest.filename, sha256: manifest.sha256,
  controls: fixture.nodes.length, masks, alphaSwatches: fixture.calibrations.length, textControls: texts,
  explicitZeroAxes, allFourPlatformLayouts: true, independentWireRoundtrip: true,
  sourceParametersMatch: true, simulatorImportParametersMatch: true, scripts: 0,
  simulatorPreview: { filename: 'simulator-fixed.png', sha256: digest(png.data), pixelChecks, maxChannelError },
  ugcTool: { ...git(ugc), importerSha256: digest(importerSource), warnings: imported.warnings },
  simulator: { ...git(simulator), warnings: secondImport.warnings },
  evidence: 'local structural/import/render checks only', deviceStatus: 'pending' };
fs.writeFileSync(path.join(here, 'verification-current.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
