#!/usr/bin/env node

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const GENERATED_HEADER = "<!-- GENERATED — DO NOT EDIT -->";
// Electric Blue rebrand recolor (owner-approved, 2026-08-16): geometry unchanged,
// cyan slot fills replaced with Electric Blue via deterministic ImageMagick recolor.
// Antialias-fringe fix (owner-approved, 2026-08-16): the recolor above only matched
// opaque pixels; partial-alpha edge pixels still carried old-cyan RGB. Re-pinned
// after remapping every alpha>0 pixel near an old-cyan anchor to its Electric Blue
// target, alpha preserved, geometry/dimensions unchanged.
const APPROVED_MARK_SHA256 = "3de8899d4f4742cefa4451e6b07064dc87c961aed09f378355af047c23aab31f";
const MARK_SOURCE = "public/brand/haulspan-mark.png";

function markSvg(encodedMark) {
  return `${GENERATED_HEADER}
<svg xmlns="http://www.w3.org/2000/svg" viewBox="89 40 334 48">
  <image width="512" height="128" href="data:image/png;base64,${encodedMark}"/>
</svg>
`;
}

function inverseMarkSvg(encodedMark) {
  return `${GENERATED_HEADER}
<svg xmlns="http://www.w3.org/2000/svg" viewBox="89 40 334 48">
  <mask id="haulspan-approved-mark-alpha" maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="128" style="mask-type:alpha">
    <image width="512" height="128" href="data:image/png;base64,${encodedMark}"/>
  </mask>
  <rect x="89" y="40" width="334" height="48" fill="#FFFFFF" mask="url(#haulspan-approved-mark-alpha)"/>
</svg>
`;
}

function faviconSvg(encodedMark) {
  return `${GENERATED_HEADER}
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="12" fill="#0B1220"/>
  <svg x="6" y="28.25" width="52" height="7.5" viewBox="89 40 334 48">
    <image width="512" height="128" href="data:image/png;base64,${encodedMark}"/>
  </svg>
</svg>
`;
}

async function writeOrCheck(path, content, check) {
  if (check) {
    let current;
    try {
      current = await readFile(path, "utf8");
    } catch {
      throw new Error(`Dirty generated brand asset: missing ${path}`);
    }
    if (current !== content) {
      throw new Error(`Dirty generated brand asset: ${path}. Run npm run generate:brand-assets.`);
    }
    return;
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, "utf8");
}

async function main() {
  const unknown = process.argv.slice(2).filter((argument) => argument !== "--check");
  if (unknown.length > 0) throw new Error(`Unknown argument: ${unknown[0]}`);
  const check = process.argv.includes("--check");
  const sourcePath = resolve(process.cwd(), MARK_SOURCE);
  const source = await readFile(sourcePath);
  const digest = createHash("sha256").update(source).digest("hex");
  if (digest !== APPROVED_MARK_SHA256) {
    throw new Error(
      `Approved Haulspan mark geometry changed: expected ${APPROVED_MARK_SHA256}, received ${digest}`
    );
  }

  const encodedMark = source.toString("base64");
  const outputs = [
    ["public/brand/haulspan-mark.svg", markSvg(encodedMark)],
    ["public/brand/haulspan-mark-inverse.svg", inverseMarkSvg(encodedMark)],
    ["public/brand/favicon.svg", faviconSvg(encodedMark)],
    ["src/app/icon.svg", faviconSvg(encodedMark)],
  ];
  for (const [path, content] of outputs) {
    await writeOrCheck(resolve(process.cwd(), path), content, check);
  }
  console.log(`${check ? "Verified" : "Generated"} ${outputs.length} Haulspan web assets from ${MARK_SOURCE}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
