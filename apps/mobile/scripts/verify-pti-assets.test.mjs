import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { deflateSync } from 'node:zlib';
import pngjs from 'pngjs';
import PngCrc from 'pngjs/lib/crc.js';
import ts from 'typescript';

import {
  MOBILE_ROOT, inspectPtiPng, verifyPtiAssets, verifyPtiRegistry,
} from './verify-pti-assets.mjs';

const registryPath = 'src/design/pti/pti-assets.ts';
const templatePath = '../../src/lib/pti-templates-carhaul.ts';
const registry = readFileSync(resolve(MOBILE_ROOT, registryPath), 'utf8');
const template = readFileSync(resolve(MOBILE_ROOT, templatePath), 'utf8');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'pti-assets-guard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mobileRoot = join(root, 'apps/mobile');
  for (const [file, content] of [[registryPath, registry], [templatePath, template]]) {
    const target = resolve(mobileRoot, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  const assetDir = join(mobileRoot, 'assets/pti');
  mkdirSync(assetDir, { recursive: true });
  // Links save 30 large copies. Every mutation UNLINKS its target first, so no
  // fixture write can change the delivered production bytes.
  for (const name of readdirSync(join(MOBILE_ROOT, 'assets/pti'))) {
    linkSync(join(MOBILE_ROOT, 'assets/pti', name), join(assetDir, name));
  }
  return { root, mobileRoot, assetDir };
}

function tinyPng(alpha = 0) {
  const image = new pngjs.PNG({ width: 3, height: 3 });
  image.data.fill(127);
  for (let offset = 3; offset < image.data.length; offset += 4) image.data[offset] = alpha;
  image.data[4 * 4 + 3] = 255; // visible center, transparent corners
  return pngjs.PNG.sync.write(image, { colorType: 6, filterType: 0 });
}

function chunk(kind, content) {
  const bytes = Buffer.alloc(content.length + 12);
  bytes.writeUInt32BE(content.length, 0);
  bytes.write(kind, 4, 4, 'ascii');
  content.copy(bytes, 8);
  bytes.writeInt32BE(PngCrc.crc32(bytes.subarray(4, bytes.length - 4)), bytes.length - 4);
  return bytes;
}

test('the actual kit decodes completely and exactly covers the live v2 template', () => {
  assert.deepEqual(verifyPtiAssets(), { assets: 30, distinctHashes: 30 });
});

test('a copied placeholder fails even with the correct filename and PNG dimensions', (t) => {
  const { mobileRoot, assetDir } = fixture(t);
  const replaced = join(assetDir, 'hydraulics.png');
  unlinkSync(replaced);
  copyFileSync(join(assetDir, 'coupling.png'), replaced);
  assert.throws(() => verifyPtiAssets(mobileRoot), /duplicate artwork bytes/);
});

test('a missing asset fails the real directory inventory', (t) => {
  const { mobileRoot, assetDir } = fixture(t);
  unlinkSync(join(assetDir, 'air_brakes.png'));
  assert.throws(() => verifyPtiAssets(mobileRoot), /PTI asset directory/);
});

test('a new v2 template item cannot silently ship without artwork', () => {
  const nextTemplate = template.replace('key: "air_brakes",', 'key: "new_air_system_check",');
  assert.notEqual(nextTemplate, template);
  assert.throws(() => verifyPtiRegistry(registry, nextTemplate), /PTI_ITEM_ASSETS: missing or unexpected keys/);
});

test('a renamed v2 zone cannot fall back to an unrelated existing image', () => {
  const nextTemplate = template.replace('key: "cab_running",', 'key: "new_cab_zone",');
  assert.throws(() => verifyPtiRegistry(registry, nextTemplate), /PTI_ZONE_ASSETS: missing or unexpected keys/);
});

test('a mapping swap fails although both imports and all files still exist', () => {
  const swapped = registry.replace('air_brakes: airBrakes,', 'air_brakes: parkingBrake,')
    .replace('parking_brake: parkingBrake,', 'parking_brake: airBrakes,');
  assert.throws(() => verifyPtiRegistry(swapped, template), /PTI_ITEM_ASSETS.air_brakes: wrong artwork mapping/);
});

test('two import identifiers cannot hide reuse of one asset file', () => {
  const reused = registry.replace("../../../assets/pti/air_brakes.png", "../../../assets/pti/parking_brake.png");
  assert.throws(() => verifyPtiRegistry(reused, template), /PNG imports must all be distinct/);
});

test('extra static imports cannot stand in for actual registry coverage', () => {
  const extra = `${registry}\nimport unusedArt from '../../../assets/pti/unreferenced.png';\n`;
  assert.throws(() => verifyPtiRegistry(extra, template), /Every imported PNG must be referenced/);
});

test('valid decoded transparent pixels pass; alpha metadata alone does not', () => {
  const measured = inspectPtiPng(tinyPng(), [3, 3]);
  assert.equal(measured.nonopaque, 8);
  assert.equal(measured.visible, 1);
  assert.throws(() => inspectPtiPng(tinyPng(255), [3, 3]), /no actual transparent pixels/);
});

test('fully invisible images cannot satisfy the transparency check', () => {
  const image = new pngjs.PNG({ width: 3, height: 3 });
  image.data.fill(0);
  assert.throws(() => inspectPtiPng(pngjs.PNG.sync.write(image), [3, 3]), /blank fully transparent artwork/);
});

test('truncation, bad CRC, wrong dimensions and trailing bytes fail', () => {
  const bytes = tinyPng();
  assert.throws(() => inspectPtiPng(bytes.subarray(0, bytes.length - 8), [3, 3]), /truncated/);
  const corrupted = Buffer.from(bytes);
  corrupted[29] ^= 1;
  assert.throws(() => inspectPtiPng(corrupted, [3, 3]), /invalid IHDR CRC/);
  assert.throws(() => inspectPtiPng(bytes, [4, 4]), /incorrect dimensions/);
  assert.throws(() => inspectPtiPng(Buffer.concat([bytes, Buffer.from('extra')]), [3, 3]), /trailing data/);
});

test('CRC-correct PNG framing cannot hide incomplete or malformed decoded scanlines', () => {
  const header = tinyPng().subarray(0, 33);
  const encode = (scanlines) => Buffer.concat([header, chunk('IDAT', deflateSync(scanlines)), chunk('IEND', Buffer.alloc(0))]);
  assert.throws(() => inspectPtiPng(encode(Buffer.alloc(38)), [3, 3]), /incomplete or extra scanline data/);
  const invalidFilter = Buffer.alloc(39);
  invalidFilter[0] = 5;
  assert.throws(() => inspectPtiPng(encode(invalidFilter), [3, 3]), /invalid scanline filter/);
});

test('runtime lookups return no guessed artwork for unknown, legacy or inherited keys', () => {
  const compiled = ts.transpileModule(registry, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  let assetId = 0;
  runInNewContext(compiled, { exports, require: () => ++assetId });
  assert.equal(typeof exports.ptiItemAsset('air_brakes'), 'number');
  assert.equal(typeof exports.ptiZoneAsset('cab_running'), 'number');
  for (const key of ['unknown', 'approach_front', 'air_builds', '__proto__', 'constructor', 'toString']) {
    assert.equal(exports.ptiItemAsset(key), undefined, `item ${key}`);
    assert.equal(exports.ptiZoneAsset(key), undefined, `zone ${key}`);
  }
});

for (const platform of ['ios', 'android']) {
  test(`EAS post-install actually invokes the PTI guard on ${platform}`, (t) => {
    const root = mkdtempSync(join(tmpdir(), 'pti-eas-hook-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const scripts = join(root, 'apps/mobile/scripts');
    const bin = join(root, 'bin');
    mkdirSync(scripts, { recursive: true });
    mkdirSync(bin);
    const hook = join(scripts, 'eas-post-install.mjs');
    const log = join(root, 'commands.jsonl');
    copyFileSync(join(MOBILE_ROOT, 'scripts/eas-post-install.mjs'), hook);
    const fakeNpm = join(bin, 'npm');
    writeFileSync(fakeNpm, `#!${process.execPath}\nrequire('node:fs').appendFileSync(process.env.PTI_GUARD_TEST_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');\n`);
    chmodSync(fakeNpm, 0o755);
    execFileSync(process.execPath, [hook], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, EAS_BUILD_PLATFORM: platform, PTI_GUARD_TEST_LOG: log },
      stdio: 'pipe',
    });
    const commands = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(commands.filter((args) => args[0] === 'run' && args[1] === 'verify:pti:assets').length, 1);
    assert.equal(commands.some((args) => args[1] === 'verify:ios:pins'), platform === 'ios');
    assert.equal(commands.some((args) => args[1] === 'verify:android:push'), platform === 'android');
  });
}
