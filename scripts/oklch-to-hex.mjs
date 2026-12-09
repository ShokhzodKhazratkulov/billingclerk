#!/usr/bin/env node
/**
 * One-off helper (Phase 0, antd migration): converts the oklch() values
 * copy-pasted from src/app/globals.css into hex, for pasting as constants
 * into src/theme/tokens.ts. NOT part of the build — run manually and paste
 * the output as a comment/constant, per plan §4.
 *
 * Usage: node scripts/oklch-to-hex.mjs "oklch(0.546 0.215 262.9)" "oklch(0.985 0 0)" ...
 */
import { formatHex, converter } from "culori";

const toRgb = converter("rgb");

function oklchToHex(input) {
  const match = input
    .trim()
    .match(/^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+%?))?\s*\)$/i);
  if (!match) {
    throw new Error(`Could not parse oklch() value: ${input}`);
  }
  const [, l, c, h, alpha] = match;
  const color = {
    mode: "oklch",
    l: Number(l),
    c: Number(c),
    h: Number(h),
    alpha: alpha ? (alpha.endsWith("%") ? Number(alpha.slice(0, -1)) / 100 : Number(alpha)) : 1,
  };
  const rgb = toRgb(color);
  return formatHex(rgb);
}

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error("Usage: node scripts/oklch-to-hex.mjs \"oklch(L C H)\" [...]");
  process.exitCode = 1;
} else {
  for (const arg of args) {
    console.log(`${arg}  ->  ${oklchToHex(arg)}`);
  }
}
