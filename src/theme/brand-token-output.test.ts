import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = resolve(process.cwd(), "scripts/generate-brand-tokens.mjs");
const SOURCE = resolve(process.cwd(), "design-tokens/haulspan.tokens.json");
const temporaryDirectories: string[] = [];

interface GeneratorResult {
  status: number | null;
  stderr: string;
  stdout: string;
  tsOutput: string | null;
  cssOutput: string | null;
  directory: string;
}

function objectAt(root: unknown, path: string[]): Record<string, unknown> {
  let cursor = root;
  for (const segment of path) {
    if (!cursor || typeof cursor !== "object" || Array.isArray(cursor)) {
      throw new Error(`Fixture path is not an object: ${path.join(".")}`);
    }
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  if (!cursor || typeof cursor !== "object" || Array.isArray(cursor)) {
    throw new Error(`Fixture path is not an object: ${path.join(".")}`);
  }
  return cursor as Record<string, unknown>;
}

function productionSource(): Record<string, unknown> {
  return JSON.parse(readFileSync(SOURCE, "utf8")) as Record<string, unknown>;
}

function runGenerator(source: Record<string, unknown>, check = false): GeneratorResult {
  const directory = mkdtempSync(join(tmpdir(), "haulspan-token-test-"));
  temporaryDirectories.push(directory);
  const sourcePath = join(directory, "tokens.json");
  const tsOutputPath = join(directory, "brand-tokens.ts");
  const cssOutputPath = join(directory, "brand-tokens.css");
  writeFileSync(sourcePath, `${JSON.stringify(source, null, 2)}\n`, "utf8");

  const args = [
    SCRIPT,
    "--source",
    sourcePath,
    "--ts-output",
    tsOutputPath,
    "--css-output",
    cssOutputPath,
  ];
  if (check) args.push("--check");
  const result = spawnSync(process.execPath, args, { encoding: "utf8" });

  return {
    status: result.status,
    stderr: result.stderr,
    stdout: result.stdout,
    tsOutput: result.status === 0 ? readFileSync(tsOutputPath, "utf8") : null,
    cssOutput: result.status === 0 ? readFileSync(cssOutputPath, "utf8") : null,
    directory,
  };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("Haulspan brand-token generator", () => {
  it("keeps the handoff vocabulary exact and emits deterministic safe names", () => {
    const result = runGenerator(productionSource());

    expect(result.status, result.stderr).toBe(0);
    expect(result.tsOutput).toMatch(/^\/\* GENERATED — DO NOT EDIT \*\//);
    expect(result.cssOutput).toMatch(/^\/\* GENERATED — DO NOT EDIT \*\//);
    expect(result.tsOutput).toContain('"primaryHover": "#1E43E0"');
    // trip.inProgress was remapped off the (now-retired) teal foundation
    // colors onto the ink family (2026-08-17 color-contract phase 1) — same
    // value as trip.completed, since "in progress" is punctuation now, not a
    // fourth hue.
    expect(result.tsOutput).toContain('"inProgress": "#10151C"');
    expect(result.cssOutput).toContain("--haulspan-semantic-color-action-primary-hover: #1E43E0;");
    expect(result.cssOutput).toContain("--haulspan-domain-color-trip-in-progress: #10151C;");
    expect(readFileSync(resolve(process.cwd(), "src/theme/generated/brand-tokens.ts"), "utf8")).toBe(
      result.tsOutput
    );
    expect(readFileSync(resolve(process.cwd(), "src/app/generated-brand-tokens.css"), "utf8")).toBe(
      result.cssOutput
    );

    const source = productionSource();
    const surface = objectAt(source, ["semantic", "color", "surface"]);
    const action = objectAt(source, ["semantic", "color", "action"]);
    const trip = objectAt(source, ["domain", "color", "trip"]);
    const capacity = objectAt(source, ["domain", "color", "capacity"]);
    expect(action).toHaveProperty("primary-hover");
    expect(action).toHaveProperty("primary-active");
    expect(trip).toHaveProperty("in-progress");
    expect(trip).toHaveProperty("all-delivered");
    expect(capacity).toHaveProperty("over-limit");
    expect(surface).toHaveProperty("sunken");
    expect(surface).toHaveProperty("header");
    expect(surface).toHaveProperty("selected");
  });

  it("rejects an unresolved alias", () => {
    const source = productionSource();
    const token = objectAt(source, ["semantic", "color", "surface", "canvas"]);
    token.$value = "{foundation.color.doesNotExist}";

    const result = runGenerator(source);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Unresolved alias");
  });

  it("rejects an invalid or incomplete mode map", () => {
    const source = productionSource();
    const token = objectAt(source, ["semantic", "color", "surface", "canvas"]);
    token.$value = {
      light: "{foundation.color.canvas}",
      dark: "{foundation.color.carbon}",
      sepia: "#123456",
    };

    const result = runGenerator(source);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Invalid modes");
  });

  it("rejects an invalid color value", () => {
    const source = productionSource();
    const token = objectAt(source, ["foundation", "color", "actionBlue"]);
    token.$value = "definitely-not-a-color";

    const result = runGenerator(source);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Invalid color value");
  });

  it("rejects token paths that normalize to one output name", () => {
    const source = productionSource();
    const colors = objectAt(source, ["foundation", "color"]);
    colors["action-blue"] = { $type: "color", $value: "#2952F5" };

    const result = runGenerator(source);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Duplicate output name");
  });

  it("fails check mode when a generated output is dirty", () => {
    const generated = runGenerator(productionSource());
    expect(generated.status, generated.stderr).toBe(0);
    const tsOutputPath = join(generated.directory, "brand-tokens.ts");
    writeFileSync(tsOutputPath, `${generated.tsOutput}/* drift */\n`, "utf8");

    const result = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "--check",
        "--source",
        join(generated.directory, "tokens.json"),
        "--ts-output",
        tsOutputPath,
        "--css-output",
        join(generated.directory, "brand-tokens.css"),
      ],
      { encoding: "utf8" }
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Dirty generated output");
  });
});
