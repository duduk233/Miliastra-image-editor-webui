// Independent wire decoding, all platform slots, roundtrip and actual GIA import.
// External checkouts are optional verification inputs; the builder uses neither.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from '../../frontend/node_modules/typescript/lib/typescript.js';

if (!process.argv[2] || !process.argv[3]) throw new Error('Usage: node verify.mjs <ugc-tool checkout> <simulator checkout>');
const here = path.dirname(fileURLToPath(import.meta.url));
const ugc = path.resolve(process.argv[2]), simulator = path.resolve(process.argv[3]);
const read = name => JSON.parse(fs.readFileSync(path.join(here, name), 'utf8'));
const probe = read('probe.json'), manifest = read('manifest.json');
const bytes = fs.readFileSync(path.join(here, manifest.filename));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
assert.equal(digest(bytes), manifest.sha256);
assert.equal(bytes.length, manifest.bytes);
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
const decoded = decode(bytes, { type: 'gia' });
const imported = readGiaControls(decoded.json, 0);
assert.equal(imported.assetKind, 'controlTemplate');
assert.equal(imported.controls.length, probe.nodes.length);
const native = new Map(imported.controls.map(n => [n.name, n]));
const original = new Map(probe.nodes.map(n => [n.id, n]));
const list = value => value === undefined ? [] : Array.isArray(value) ? value : [value];
const raw = new Map([decoded.json['1'], ...list(decoded.json['2'])].map(u => [u['1']['4'], u]));
const component = (unit, tag) => list(unit['19']['1']['505']).find(p => String(tag) in p)?.['503']?.[String(tag + 1)];
const color = n => (n.alphaByte * 2 ** 24 + parseInt(n.color.slice(1), 16)) >>> 0;
const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1e-5, `${label}: ${actual} vs ${expected}`);
let masks = 0, soft = 0, explicitZeroAxes = 0;
for (const n of probe.nodes) {
  const actual = native.get(n.id), parent = original.get(n.parent) ?? n;
  assert.ok(actual, n.id);
  assert.equal(actual.type, n.kind, n.id);
  assert.equal(actual.parentSourceNodeIndex, n.parent ? native.get(n.parent).sourceNodeIndex : null, n.id);
  for (const [key, value] of Object.entries({
    sizeDeltaX: n.size[0], sizeDeltaY: n.size[1], anchoredPositionX: n.center[0] - parent.center[0],
    anchoredPositionY: parent.center[1] - n.center[1], scaleX: 1, scaleY: 1, scaleZ: 1,
    rotationX: 0, rotationY: 0, rotationZ: 0, pivotX: .5, pivotY: .5,
  })) near(actual.layout[key], value, `${n.id}.${key}`);
  const unit = raw.get(actual.sourceNodeIndex);
  assert.equal(unit['5'], n.parent ? 15 : 70);
  if (n.kind === 'image') {
    const slot = component(unit, 83), config = component(unit, 84);
    assert.equal(Number(slot['502']) >>> 0, color(n), n.id);
    assert.equal(slot['503'], n.asset, `${n.id}: mask shape asset`);
    assert.equal(slot['504'] ?? 0, 0, `${n.id}: Basic`);
    assert.equal(config['514'] ?? 0, 0, `${n.id}: fill disabled`);
    assert.equal(config['516'] ?? 0, 0, `${n.id}: reverse disabled`);
    assert.equal(actual.properties.enableMask, Boolean(n.mask), n.id);
    assert.equal(actual.properties.enableSoftEdge, Boolean(n.enableSoftEdge), n.id);
    if (n.mask) {
      masks++;
      soft += Number(n.enableSoftEdge);
      assert.equal(config['510'], 1, `${n.id}: Pixel`);
      for (const [axis, key] of ['501', '502'].entries()) {
        assert.ok(Object.hasOwn(config['511'], key), `${n.id}: explicit width ${key}`);
        near(config['511'][key], n.feather[axis], `${n.id}: width ${axis}`);
        if (n.feather[axis] === 0) explicitZeroAxes++;
      }
      near(actual.properties.softEdgeWidthX, n.feather[0], n.id);
      near(actual.properties.softEdgeWidthY, n.feather[1], n.id);
      near(config['512'], 85, n.id);
      near(config['513'], 85, n.id);
      assert.equal(n.alphaByte, 0);
    }
  } else if (n.kind === 'text') {
    const config = component(unit, 74);
    assert.equal(actual.properties.text, n.text);
    assert.equal(config['502'], 1, 'adaptive text');
    assert.ok(config['513'] < config['512']);
    assert.ok(n.size[1] >= n.fontSize + 20);
  }
}
assert.equal(masks, 30);
assert.equal(soft, 24);
assert.equal(explicitZeroAxes, 24);
for (const platform of [1, 2, 3]) assert.deepEqual(readGiaControls(decoded.json, platform).controls.map(n => n.layout), imported.controls.map(n => n.layout));

// Independent codecs may represent decoded UTF-8 strings as base64 wrappers.
const canonical = document => {
  const types = new Map(document.dtype_csv.split(/\r?\n/).map(line => { const [p, , type] = line.split(','); return [p, type]; }));
  const visit = (owner, prefix = '') => {
    for (const [key, value] of Object.entries(owner)) {
      const field = prefix ? `${prefix}/${key}` : key;
      const convert = item => {
        if (types.get(field) === 'string' && typeof item === 'string' && item.startsWith('base64:')) return `string:${Buffer.from(item.slice(7), 'base64').toString('utf8')}`;
        if (item && typeof item === 'object') visit(item, field);
        return item;
      };
      owner[key] = Array.isArray(value) ? value.map(convert) : convert(value);
    }
  };
  visit(document.json);
  return document;
};
canonical(decoded);
const roundtrip = canonical(decode(encode(decoded, { type: 'gia' }), { type: 'gia' }));
assert.deepEqual(roundtrip.json, decoded.json);
assert.deepEqual(readGiaControls(roundtrip.json, 0).controls, imported.controls);

const fromSimulator = file => import(pathToFileURL(path.join(simulator, file)).href);
const { importGia, createStudio } = await fromSimulator('studio/index.js');
const { renderEditorPng } = await fromSimulator('studio/host-png.js');
const simImport = importGia(bytes), simNodes = new Map();
const walk = n => { if (n.kind !== 'server-container') simNodes.set(n.name, n); for (const child of n.children || []) walk(child); };
walk(simImport.project.root);
assert.equal(simNodes.size, probe.nodes.length);
for (const n of probe.nodes) {
  const actual = simNodes.get(n.id), parent = original.get(n.parent) ?? n;
  assert.ok(actual, n.id);
  assert.equal(actual.scriptMappingIds.length, 0);
  for (const transform of Object.values(actual.transformByPlatform)) {
    assert.deepEqual(transform.scale, { x: 1, y: 1, z: 1 });
    assert.deepEqual(transform.rotation, { x: 0, y: 0, z: 0 });
    assert.deepEqual(transform.size, { x: n.size[0], y: n.size[1] });
    assert.deepEqual(transform.offset, { x: n.center[0] - parent.center[0], y: parent.center[1] - n.center[1] });
  }
  if (n.kind !== 'image') continue;
  assert.equal(actual.imageId, n.asset, n.id);
  assert.equal(actual.imageColor >>> 0, color(n), n.id);
  assert.equal(actual.imageType, 'Basic');
  assert.equal(actual.enableMask, Boolean(n.mask));
  assert.equal(actual.enableSoftEdge, Boolean(n.enableSoftEdge));
  assert.equal(actual.enableFill, false);
  assert.equal(actual.reverseMaskArea, false);
  if (n.mask) {
    assert.equal(actual.softEdgeMode, 'Pixel');
    assert.deepEqual([actual.softEdgeWidthX, actual.softEdgeWidthY], n.feather);
    assert.equal(actual.children.length, 1);
    assert.equal(actual.children[0].imageId, 100001, 'content stays rectangular');
    assert.equal(actual.children[0].imageColor >>> 0, 0xffffffff);
  }
}
const studio = createStudio(simImport.project), snapshot = studio.get();
assert.deepEqual([snapshot.canvas.width, snapshot.canvas.height], probe.canvas);
assert.equal(snapshot.boxes.length, probe.nodes.length);
const png = renderEditorPng(snapshot);
// Keep the delivered, pre-fix render as an immutable comparison input.
fs.writeFileSync(path.join(here, 'simulator-fixed.png'), png.data);
const { createCanvas, loadImage } = createRequire(path.join(simulator, 'studio/package.json'))('@napi-rs/canvas');
const ctx = createCanvas(1600, 900).getContext('2d');
ctx.drawImage(await loadImage(png.data), 0, 0);
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
let pixelChecks = 0;
const check = (x, y, expected, label) => {
  const pixel = [...ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data];
  assert.equal(pixel[3], 255, label);
  expected.forEach((v, i) => assert.ok(Math.abs(pixel[i] - v) <= 2, `${label}: ${pixel} vs ${expected}`));
  pixelChecks++;
};
for (const swatch of probe.calibrations) {
  const bg = rgb(swatch.background), fg = rgb(swatch.foreground);
  check(...swatch.center, bg.map((v, i) => Math.round(v + (fg[i] - v) * swatch.alpha)), swatch.id);
}
for (const sample of probe.samples) {
  const [x, y] = sample.center;
  check(x, y, rgb(sample.asset === 100006 ? sample.background : sample.foreground), sample.id + ' center / ring hole');
  check(x + 66, y, rgb(sample.background), sample.id + ' outside mask');
  if (sample.column === '1' && sample.asset !== 100001) check(x - 52, y - 52, rgb(sample.background), sample.id + ' empty corner');
}
for (const mark of probe.fiducials) check(...mark.center, [255, 255, 255], mark.id);
const report = { id: probe.id, filename: manifest.filename, sha256: manifest.sha256,
  controls: probe.nodes.length, maskSamples: masks, featherEnabledSamples: soft, hardReferences: masks - soft,
  explicitZeroAxes, imageAssets: manifest.imageAssets, allFourPlatformLayouts: true,
  independentWireRoundtrip: true, sourceParametersMatch: true, simulatorImportParametersMatch: true,
  scripts: 0, simulatorPreview: { filename: 'simulator-fixed.png', sha256: digest(png.data), pixelChecks },
  warnings: { independentImporter: imported.warnings, simulator: simImport.warnings },
  evidence_source: 'observed', runtime: 'simulator', device_status: 'not_required',
  scope: 'local structural/import/render checks; device comparison is recorded separately with the original PNG' };
fs.writeFileSync(path.join(here, 'verification-current.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
