#!/usr/bin/env node

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import pngjs from 'pngjs';
import ts from 'typescript';

export const MOBILE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REGISTRY = 'src/design/pti/pti-assets.ts';
const TEMPLATE = '../../src/lib/pti-templates-carhaul.ts';
const ASSET_PREFIX = '../../../assets/pti/';
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function parse(source, name) {
  const tree = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  assert.equal(tree.parseDiagnostics.length, 0, `${name}: invalid TypeScript`);
  return tree;
}

function unwrap(node) {
  while (node && (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
    || ts.isParenthesizedExpression(node))) node = node.expression;
  return node;
}

function exportedValue(tree, name) {
  const matches = tree.statements.filter(ts.isVariableStatement).flatMap((statement) =>
    statement.declarationList.declarations
      .filter((declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === name)
      .map((declaration) => ({ statement, declaration })));
  assert.equal(matches.length, 1, `Expected one declaration for ${name}`);
  assert.ok(matches[0].statement.modifiers?.some((entry) => entry.kind === ts.SyntaxKind.ExportKeyword),
    `${name} must be exported`);
  return unwrap(matches[0].declaration.initializer);
}

function properties(node, context) {
  node = unwrap(node);
  assert.ok(node && ts.isObjectLiteralExpression(node), `${context}: expected an explicit object`);
  const result = new Map();
  for (const property of node.properties) {
    assert.ok(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property),
      `${context}: spread/computed members hide asset coverage`);
    assert.ok(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name),
      `${context}: keys must be literal`);
    const key = property.name.text;
    assert.ok(!result.has(key), `${context}: duplicate key ${key}`);
    result.set(key, ts.isShorthandPropertyAssignment(property) ? property.name : unwrap(property.initializer));
  }
  return result;
}

function stringKey(node, context) {
  const key = properties(node, context).get('key');
  assert.ok(key && ts.isStringLiteral(key), `${context}: expected a literal key`);
  return key.text;
}

function sameMembers(actual, expected, context) {
  assert.deepEqual([...actual].sort(), [...expected].sort(), `${context}: missing or unexpected keys`);
}

/** Read the real v2 template with the TS parser; no parallel hardcoded item list. */
export function templateAssetKeys(templateSource) {
  const sections = exportedValue(parse(templateSource, TEMPLATE), 'CARHAUL_V2_SECTIONS');
  assert.ok(sections && ts.isArrayLiteralExpression(sections), 'v2 sections must be an explicit array');
  const zones = [];
  const items = [];
  for (const section of sections.elements) {
    zones.push(stringKey(section, 'v2 section'));
    const sectionItems = properties(section, 'v2 section').get('items');
    assert.ok(sectionItems && ts.isArrayLiteralExpression(sectionItems), 'v2 items must be an explicit array');
    for (const item of sectionItems.elements) {
      assert.ok(ts.isCallExpression(item) && ts.isIdentifier(item.expression)
        && item.expression.text === 'v2' && item.arguments.length === 1,
      'v2 item shape changed; update the asset coverage reader');
      items.push(stringKey(item.arguments[0], 'v2 item'));
    }
  }
  assert.ok(zones.length && items.length, 'v2 template cannot be empty');
  assert.equal(new Set(zones).size, zones.length, 'Duplicate v2 zone keys');
  assert.equal(new Set(items).size, items.length, 'Duplicate v2 item keys');
  return { zones, items };
}

/** Check semantic key → imported filename, so swapping two valid PNGs fails. */
export function verifyPtiRegistry(registrySource, templateSource) {
  const { zones, items } = templateAssetKeys(templateSource);
  const tree = parse(registrySource, REGISTRY);
  const imports = new Map();
  for (const node of tree.statements.filter(ts.isImportDeclaration)) {
    assert.ok(ts.isStringLiteral(node.moduleSpecifier) && node.importClause?.name,
      'PTI imports must be static default PNG imports');
    const path = node.moduleSpecifier.text;
    assert.ok(path.startsWith(ASSET_PREFIX) && /^[a-z_]+\.png$/.test(path.slice(ASSET_PREFIX.length)),
      `Unexpected PTI import ${path}`);
    const name = node.importClause.name.text;
    assert.ok(!imports.has(name), `Duplicate import identifier ${name}`);
    imports.set(name, path.slice(ASSET_PREFIX.length));
  }
  assert.equal(new Set(imports.values()).size, imports.size, 'PNG imports must all be distinct');
  const expected = new Map();
  const usedImports = new Set();
  function checkAsset(node, filename, dimensions, context) {
    assert.ok(node && ts.isIdentifier(node), `${context}: must reference one static import`);
    assert.equal(imports.get(node.text), filename, `${context}: wrong artwork mapping`);
    assert.ok(!usedImports.has(node.text), `${context}: reused artwork import`);
    usedImports.add(node.text);
    expected.set(filename, dimensions);
  }
  function checkMap(name, entries, dimensions) {
    const members = properties(exportedValue(tree, name), name);
    sameMembers(members.keys(), entries.map(([key]) => key), name);
    for (const [key, filename] of entries) checkAsset(members.get(key), filename, dimensions, `${name}.${key}`);
  }
  checkMap('PTI_ITEM_ASSETS', items.map((key) => [key, `${key}.png`]), [2048, 2048]);
  checkMap('PTI_ZONE_ASSETS', zones.map((key) => [key, `zone_${key}.png`]), [2048, 1365]);
  checkMap('PTI_STATUS_ASSETS', [
    ['pass', 'status_pass.png'], ['defect', 'status_defect.png'],
    ['critical', 'status_critical.png'], ['photo', 'status_photo_required.png'],
  ], [2048, 2048]);
  checkAsset(exportedValue(tree, 'PTI_WALK_MAP'), 'walk_map.png', [2048, 1365], 'PTI_WALK_MAP');
  checkAsset(exportedValue(tree, 'PTI_STYLE_ANCHOR'), 'style_anchor.png', [2048, 1365], 'PTI_STYLE_ANCHOR');
  sameMembers(usedImports, imports.keys(), 'Every imported PNG must be referenced');
  return expected;
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * The delivered kit is noninterlaced RGBA8. Strict framing and inflate length
 * checks close pngjs 3's permissive trailing/truncated-stream behavior; pngjs
 * then unfilters and decodes every pixel. No image is modified or re-exported.
 */
export function inspectPtiPng(bytes, dimensions, name = 'PNG') {
  assert.ok(bytes.length >= 33 && bytes.subarray(0, 8).equals(PNG_SIGNATURE), `${name}: invalid PNG signature`);
  assert.equal(bytes.toString('ascii', 12, 16), 'IHDR', `${name}: IHDR must be first`);
  assert.equal(bytes.readUInt32BE(8), 13, `${name}: invalid IHDR size`);
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  assert.deepEqual([width, height], dimensions, `${name}: incorrect dimensions`);
  assert.deepEqual([...bytes.subarray(24, 29)], [8, 6, 0, 0, 0], `${name}: expected noninterlaced RGBA8 PNG`);
  const compressed = [];
  let ended = false;
  let closedData = false;
  for (let offset = 8; offset < bytes.length;) {
    assert.ok(offset + 12 <= bytes.length, `${name}: truncated chunk header`);
    const length = bytes.readUInt32BE(offset);
    const end = offset + length + 12;
    assert.ok(end <= bytes.length, `${name}: truncated PNG chunk`);
    const kind = bytes.toString('ascii', offset + 4, offset + 8);
    assert.equal(crc32(bytes.subarray(offset + 4, end - 4)), bytes.readUInt32BE(end - 4), `${name}: invalid ${kind} CRC`);
    assert.ok(kind !== 'IHDR' || offset === 8, `${name}: repeated IHDR`);
    assert.ok(!['acTL', 'fcTL', 'fdAT', 'tRNS'].includes(kind), `${name}: unsupported animated/transparency chunks`);
    assert.ok(!/^[A-Z]/.test(kind) || ['IHDR', 'PLTE', 'IDAT', 'IEND'].includes(kind), `${name}: unknown critical chunk ${kind}`);
    if (kind === 'IDAT') {
      assert.ok(!closedData, `${name}: IDAT chunks must be contiguous`);
      compressed.push(bytes.subarray(offset + 8, end - 4));
    } else if (compressed.length) closedData = true;
    offset = end;
    if (kind === 'IEND') {
      assert.ok(length === 0 && end === bytes.length, `${name}: invalid IEND or trailing data`);
      ended = true;
      break;
    }
  }
  assert.ok(ended && compressed.length, `${name}: missing IEND or IDAT`);
  const stride = width * 4 + 1;
  const packed = Buffer.concat(compressed);
  const inflated = inflateSync(packed, { maxOutputLength: stride * height + 1, info: true });
  assert.equal(inflated.engine.bytesWritten, packed.length, `${name}: extra compressed data`);
  assert.equal(inflated.buffer.length, stride * height, `${name}: incomplete or extra scanline data`);
  for (let row = 0; row < height; row++) assert.ok(inflated.buffer[row * stride] <= 4, `${name}: invalid scanline filter`);
  const decoded = pngjs.PNG.sync.read(bytes, { checkCRC: true });
  assert.equal(decoded.data.length, width * height * 4, `${name}: incomplete pixel decode`);
  let nonopaque = 0;
  let visible = 0;
  for (let index = 3; index < decoded.data.length; index += 4) {
    if (decoded.data[index] < 255) nonopaque++;
    if (decoded.data[index] > 0) visible++;
  }
  assert.ok(nonopaque > 0, `${name}: no actual transparent pixels`);
  assert.ok(visible > 0, `${name}: blank fully transparent artwork`);
  for (const pixel of [0, width - 1, width * (height - 1), width * height - 1]) {
    assert.equal(decoded.data[pixel * 4 + 3], 0, `${name}: corner must be fully transparent`);
  }
  return { width, height, nonopaque, visible };
}

export function verifyPtiAssets(mobileRoot = MOBILE_ROOT) {
  const expected = verifyPtiRegistry(
    readFileSync(resolve(mobileRoot, REGISTRY), 'utf8'),
    readFileSync(resolve(mobileRoot, TEMPLATE), 'utf8'),
  );
  const assetDir = resolve(mobileRoot, 'assets/pti');
  sameMembers(readdirSync(assetDir), expected.keys(), 'PTI asset directory');
  const assets = new Map();
  const hashes = new Map();
  for (const name of expected.keys()) {
    const bytes = readFileSync(resolve(assetDir, name));
    const hash = createHash('sha256').update(bytes).digest('hex');
    assert.ok(!hashes.has(hash), `${name}: duplicate artwork bytes with ${hashes.get(hash)}`);
    hashes.set(hash, name);
    assets.set(name, bytes);
  }
  for (const [name, dimensions] of expected) inspectPtiPng(assets.get(name), dimensions, name);
  return { assets: assets.size, distinctHashes: hashes.size };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = verifyPtiAssets();
    console.log(`[verify-pti-assets] ${result.assets} PNGs decoded; template, mappings, sizes, transparency and distinct hashes passed.`);
  } catch (error) {
    console.error('[verify-pti-assets]', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
