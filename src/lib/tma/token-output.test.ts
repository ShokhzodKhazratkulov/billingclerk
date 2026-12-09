import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateTmaTokenCss } from "./platform/token-css";

describe("generated TMA token CSS", () => {
  it("matches the committed output exactly", async () => {
    const output = await readFile(
      resolve(process.cwd(), "src/app/tma/tokens.css"),
      "utf8"
    );
    expect(output).toBe(generateTmaTokenCss());
  });

  it("contains explicit light, dark, and reduced-motion modes", () => {
    const css = generateTmaTokenCss();
    expect(css).toContain('[data-tma-theme="light"]');
    expect(css).toContain('[data-tma-theme="dark"]');
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain("--tma-color-signal-action:");
    expect(css).toContain(
      "--tma-focus-ring: rgb(var(--tma-color-signal-action) / 1);"
    );
  });

  it("isolates shared semantic utilities inside Telegram's active theme", () => {
    const css = generateTmaTokenCss();
    expect(css).toContain("--background: var(--tma-secondary-bg);");
    expect(css).toContain("--foreground: var(--tma-text);");
    expect(css).toContain("--muted-foreground: var(--tma-hint);");
    expect(css).toContain(
      "--input: rgb(var(--tma-color-input-outline) / 1);"
    );
    expect(css).toContain("--ring: var(--tma-focus-ring);");
  });

  it("wires the authored type scale into semantic and existing TMA utilities", () => {
    const css = generateTmaTokenCss();
    expect(css).toContain(".tma-root .tma-type-caption");
    expect(css).toContain(".tma-root .tma-type-title");
    expect(css).toContain(".tma-root .text-xs");
    expect(css).toContain(".tma-root .text-sm");
    expect(css).toContain("font-size: var(--tma-type-label-size);");
    expect(css).toContain("font-size: var(--tma-type-bodySmall-size);");
  });

  it("consumes portable spacing, radius, and layout tokens in the TMA shell", async () => {
    const [structuralCss, shell] = await Promise.all([
      readFile(resolve(process.cwd(), "src/app/globals.css"), "utf8"),
      readFile(
        resolve(process.cwd(), "src/components/tma/tma-shell.tsx"),
        "utf8"
      ),
    ]);
    const consumers = `${structuralCss}\n${shell}`;

    for (const token of [
      "--tma-space-1",
      "--tma-space-2",
      "--tma-space-3",
      "--tma-space-4",
      "--tma-radius-control",
      "--tma-radius-card",
      "--tma-radius-pill",
      "--tma-content-max",
    ]) {
      expect(consumers).toContain(`var(${token})`);
    }
  });
});
