#!/usr/bin/env node

import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const GENERATED_HEADER = "/* GENERATED — DO NOT EDIT */";
const DEFAULT_SOURCE = "design-tokens/haulspan.tokens.json";
const DEFAULT_TS_OUTPUT = "src/theme/generated/brand-tokens.ts";
const DEFAULT_CSS_OUTPUT = "src/app/generated-brand-tokens.css";
const REQUIRED_NAMESPACES = ["foundation", "semantic", "domain", "component"];
const REQUIRED_PATHS = [
  "semantic.color.surface.canvas",
  "semantic.color.surface.raised",
  "semantic.color.surface.sunken",
  "semantic.color.surface.header",
  "semantic.color.surface.selected",
  "semantic.color.text.primary",
  "semantic.color.text.secondary",
  "semantic.color.action.primary",
  "semantic.color.action.primary-hover",
  "semantic.color.action.primary-active",
  "semantic.color.focus",
  "semantic.color.border.subtle",
  "semantic.color.border.strong",
  "domain.color.trip.planning",
  "domain.color.trip.ready",
  "domain.color.trip.released",
  "domain.color.trip.in-progress",
  "domain.color.trip.all-delivered",
  "domain.color.trip.completed",
  "domain.color.trip.cancelled",
  "domain.color.capacity.assigned",
  "domain.color.capacity.available",
  "domain.color.capacity.unknown",
  "domain.color.capacity.over-limit",
  "domain.color.finance.paid",
  "domain.color.finance.overdue",
];

function parseArgs(argv) {
  const args = {
    check: false,
    source: DEFAULT_SOURCE,
    tsOutput: DEFAULT_TS_OUTPUT,
    cssOutput: DEFAULT_CSS_OUTPUT,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--check") {
      args.check = true;
      continue;
    }
    if (
      argument === "--source" ||
      argument === "--ts-output" ||
      argument === "--css-output"
    ) {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`${argument} requires a path`);
      }
      index += 1;
      if (argument === "--source") args.source = value;
      if (argument === "--ts-output") args.tsOutput = value;
      if (argument === "--css-output") args.cssOutput = value;
      continue;
    }
    throw new Error(`Unknown argument: ${argument}`);
  }

  return args;
}

function collectTokens(source) {
  const tokens = new Map();

  function visit(value, path) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`Invalid token group at ${path.join(".") || "<root>"}`);
    }

    if (Object.hasOwn(value, "$value")) {
      const tokenPath = path.join(".");
      if (!tokenPath) throw new Error("A token must have a non-empty path");
      if (tokens.has(tokenPath)) throw new Error(`Duplicate token path: ${tokenPath}`);
      if (value.$type !== "color") {
        throw new Error(`Invalid token type at ${tokenPath}: expected color`);
      }
      tokens.set(tokenPath, { type: value.$type, value: value.$value });
      return;
    }

    for (const key of Object.keys(value).sort()) {
      if (key.startsWith("$")) continue;
      visit(value[key], [...path, key]);
    }
  }

  for (const namespace of REQUIRED_NAMESPACES) {
    if (!source[namespace] || typeof source[namespace] !== "object") {
      throw new Error(`Missing required namespace: ${namespace}`);
    }
    visit(source[namespace], [namespace]);
  }

  for (const path of REQUIRED_PATHS) {
    if (!tokens.has(path)) throw new Error(`Missing required token: ${path}`);
  }

  return tokens;
}

function readModes(source) {
  const modes = source.$extensions?.["com.haulspan.tokens"]?.modes;
  if (!Array.isArray(modes) || modes.length === 0) {
    throw new Error("$extensions.com.haulspan.tokens.modes must be a non-empty array");
  }
  if (modes.some((mode) => typeof mode !== "string" || !mode)) {
    throw new Error("Every token mode must be a non-empty string");
  }
  if (new Set(modes).size !== modes.length) {
    throw new Error("Token modes must be unique");
  }
  if (modes.join(",") !== "light,dark") {
    throw new Error(`Invalid token modes: expected light,dark; received ${modes.join(",")}`);
  }
  return modes;
}

function isAlias(value) {
  return typeof value === "string" && /^\{[^{}]+\}$/.test(value);
}

function isValidColor(value) {
  if (typeof value !== "string") return false;
  if (/^#[0-9A-F]{6}$/i.test(value)) return true;
  const match = value.match(
    /^rgba\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(0|1|0?\.\d+)\s*\)$/i
  );
  if (!match) return false;
  const channels = match.slice(1, 4).map(Number);
  const alpha = Number(match[4]);
  return channels.every((channel) => channel >= 0 && channel <= 255) && alpha >= 0 && alpha <= 1;
}

function rawValueForMode(tokenPath, value, mode, modes) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Invalid value at ${tokenPath}: expected a color or mode map`);
  }

  const keys = Object.keys(value).sort();
  const expected = [...modes].sort();
  const unexpected = keys.filter((key) => !modes.includes(key));
  const missing = modes.filter((key) => !Object.hasOwn(value, key));
  if (unexpected.length > 0 || missing.length > 0 || keys.join(",") !== expected.join(",")) {
    throw new Error(
      `Invalid modes at ${tokenPath}: missing [${missing.join(", ")}], unexpected [${unexpected.join(", ")}]`
    );
  }
  return value[mode];
}

function resolveTokens(tokens, modes) {
  const resolved = Object.fromEntries(modes.map((mode) => [mode, new Map()]));

  function resolveToken(tokenPath, mode, stack) {
    const modeMap = resolved[mode];
    if (modeMap.has(tokenPath)) return modeMap.get(tokenPath);
    if (stack.includes(tokenPath)) {
      throw new Error(`Circular alias in ${mode}: ${[...stack, tokenPath].join(" -> ")}`);
    }

    const token = tokens.get(tokenPath);
    if (!token) throw new Error(`Unresolved alias in ${mode}: ${tokenPath}`);
    const raw = rawValueForMode(tokenPath, token.value, mode, modes);
    let value = raw;
    if (isAlias(raw)) {
      value = resolveToken(raw.slice(1, -1), mode, [...stack, tokenPath]);
    }
    if (!isValidColor(value)) {
      throw new Error(`Invalid color value at ${tokenPath} (${mode}): ${String(value)}`);
    }
    modeMap.set(tokenPath, value);
    return value;
  }

  for (const mode of modes) {
    for (const tokenPath of [...tokens.keys()].sort()) {
      resolveToken(tokenPath, mode, []);
    }
  }
  return resolved;
}

function cssSegment(value) {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
}

function cssVariableForPath(tokenPath) {
  return `--haulspan-${tokenPath.split(".").map(cssSegment).join("-")}`;
}

function validateOutputNames(tokens) {
  const byOutputName = new Map();
  for (const tokenPath of [...tokens.keys()].sort()) {
    const outputName = cssVariableForPath(tokenPath);
    const previous = byOutputName.get(outputName);
    if (previous) {
      throw new Error(`Duplicate output name ${outputName}: ${previous}, ${tokenPath}`);
    }
    byOutputName.set(outputName, tokenPath);
  }
}

function tsSegment(value) {
  return value.replace(/-([a-z0-9])/g, (_, character) => character.toUpperCase());
}

function setNested(target, path, value) {
  let cursor = target;
  const safePath = path.map(tsSegment);
  for (const segment of safePath.slice(0, -1)) {
    cursor[segment] ??= {};
    cursor = cursor[segment];
  }
  cursor[safePath.at(-1)] = value;
}

function generateTypeScript(resolved, modes) {
  const output = {};
  for (const mode of modes) {
    const nested = {};
    for (const [tokenPath, value] of [...resolved[mode]].sort(([a], [b]) => a.localeCompare(b))) {
      setNested(nested, tokenPath.split("."), value);
    }
    output[mode] = nested;
  }

  return [
    GENERATED_HEADER,
    "",
    `export const HAULSPAN_BRAND_TOKENS = ${JSON.stringify(output, null, 2)} as const;`,
    "",
    "export type HaulspanBrandMode = keyof typeof HAULSPAN_BRAND_TOKENS;",
    "",
  ].join("\n");
}

function renderCssRule(selector, declarations) {
  return [
    `${selector} {`,
    ...declarations.map(([name, value]) => `  ${name}: ${value};`),
    "}",
  ].join("\n");
}

function generateCss(resolved, modes) {
  const [lightMode, darkMode] = modes;
  const light = [...resolved[lightMode]].sort(([a], [b]) => a.localeCompare(b));
  const lightDeclarations = light.map(([tokenPath, value]) => [cssVariableForPath(tokenPath), value]);
  const darkDeclarations = [...resolved[darkMode]]
    .sort(([a], [b]) => a.localeCompare(b))
    .filter(([tokenPath, value]) => resolved[lightMode].get(tokenPath) !== value)
    .map(([tokenPath, value]) => [cssVariableForPath(tokenPath), value]);

  return [
    GENERATED_HEADER,
    "/* Source: design-tokens/haulspan.tokens.json */",
    "",
    renderCssRule(":root", lightDeclarations),
    "",
    renderCssRule(".dark", darkDeclarations),
    "",
  ].join("\n");
}

async function readJson(path) {
  let parsed;
  try {
    parsed = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new Error(`Could not read token source ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Token source root must be an object");
  }
  return parsed;
}

async function writeOrCheck(path, content, check) {
  if (check) {
    let current;
    try {
      current = await readFile(path, "utf8");
    } catch {
      throw new Error(`Dirty generated output: missing ${path}`);
    }
    if (current !== content) {
      throw new Error(`Dirty generated output: ${path}. Run npm run generate:brand-tokens.`);
    }
    return;
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, "utf8");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const sourcePath = resolve(process.cwd(), args.source);
  const tsOutputPath = resolve(process.cwd(), args.tsOutput);
  const cssOutputPath = resolve(process.cwd(), args.cssOutput);
  const source = await readJson(sourcePath);
  const modes = readModes(source);
  const tokens = collectTokens(source);
  validateOutputNames(tokens);
  const resolved = resolveTokens(tokens, modes);

  const typescript = generateTypeScript(resolved, modes);
  await writeOrCheck(tsOutputPath, typescript, args.check);
  await writeOrCheck(cssOutputPath, generateCss(resolved, modes), args.check);

  const verb = args.check ? "Verified" : "Generated";
  const outputs = [tsOutputPath, cssOutputPath].map((path) =>
    relative(process.cwd(), path)
  );
  console.log(`${verb} ${outputs.join(", ")} from ${relative(process.cwd(), sourcePath)}`);
}

const isDirectExecution = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isDirectExecution) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
