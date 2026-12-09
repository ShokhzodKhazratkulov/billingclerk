import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { STATUS_DOT_COLOR_CLASS } from "./status-dot";
import { loadStatusAccentClass } from "@/lib/status-colors";

/**
 * The web contrast gate this surface never had.
 *
 * apps/mobile has contrast-gate.test.ts and it is the only reason the mobile
 * remap could be trusted. The web side had nothing, so the 2026-08-17 color
 * contract shipped an AA failure to Settings that no test could see, and the
 * R4 dot grammar arrived with its ratios written in a PROSE COMMENT — which
 * cannot redden when a token moves.
 *
 * This re-derives every ratio from generated-brand-tokens.css at test time.
 * A status dot and an accent rail are small non-text graphical objects, so
 * WCAG 1.4.11 asks 3:1 against whatever they sit on.
 *
 * It reads the GENERATED css rather than the token json on purpose: the css is
 * what the browser actually resolves, and it is the artifact a hand-edit would
 * drift.
 */

const CSS_PATH = resolve(process.cwd(), "src/app/generated-brand-tokens.css");
const css = readFileSync(CSS_PATH, "utf8");

/** `--haulspan-...: #RRGGBB;` occurrences, in file order: light block, then dark. */
function readTokens(): { light: Map<string, string>; dark: Map<string, string> } {
  const light = new Map<string, string>();
  const dark = new Map<string, string>();
  // The generator emits the light palette on :root and the dark palette in the
  // block that follows it. Split on the second selector rather than counting
  // braces so a formatting change does not silently put every token in `light`.
  const darkStart = css.indexOf("{", css.indexOf("}") + 1);
  const pattern = /(--haulspan-[a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g;
  for (const m of css.matchAll(pattern)) {
    const target = m.index !== undefined && m.index > darkStart ? dark : light;
    target.set(m[1], m[2].toUpperCase());
  }
  return { light, dark };
}

const { light, dark } = readTokens();

/**
 * Tailwind utility -> the haulspan token it resolves to, transitively, via
 * src/app/globals.css. Kept explicit rather than parsed: globals.css is
 * hand-written and a parse of it would be a second thing to get wrong. If a
 * mapping here goes stale the token lookup below throws rather than passing.
 */
const CLASS_TO_TOKEN: Record<string, string> = {
  "bg-success": "--haulspan-semantic-color-feedback-success-base",
  "bg-warning": "--haulspan-semantic-color-feedback-warning-base",
  "bg-danger": "--haulspan-semantic-color-feedback-danger-base",
  "bg-info": "--haulspan-semantic-color-feedback-info-base",
  "bg-muted-foreground": "--haulspan-semantic-color-text-secondary",
  "bg-money-pos": "--haulspan-semantic-color-feedback-success-base",
};

/** Every surface a dot or an accent rail is actually drawn on in this tree. */
const SURFACES: Record<string, string> = {
  "card/raised": "--haulspan-semantic-color-surface-raised",
  canvas: "--haulspan-semantic-color-surface-canvas",
  header: "--haulspan-semantic-color-surface-header",
};

const WARNING_TEXT_SURFACES: Record<string, string> = {
  ...SURFACES,
  sunken: "--haulspan-semantic-color-surface-sunken",
  "warning container": "--haulspan-semantic-color-feedback-warning-container",
};

function hexToRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function relativeLuminance(hex: string): number {
  const channel = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

function resolve1(cls: string, scheme: Map<string, string>): string {
  const token = CLASS_TO_TOKEN[cls];
  if (!token) throw new Error(`No token mapping for utility "${cls}" — add it to CLASS_TO_TOKEN.`);
  const hex = scheme.get(token);
  if (!hex) throw new Error(`Token ${token} is not emitted by generated-brand-tokens.css.`);
  return hex;
}

const SCHEMES: Array<[string, Map<string, string>]> = [
  ["light", light],
  ["dark", dark],
];

describe("status dot and accent contrast (WCAG 1.4.11 non-text, >= 3:1)", () => {
  it("emits both palettes", () => {
    expect(light.size).toBeGreaterThan(20);
    expect(dark.size).toBeGreaterThan(20);
  });

  for (const [schemeName, scheme] of SCHEMES) {
    for (const [variant, cls] of Object.entries(STATUS_DOT_COLOR_CLASS)) {
      for (const [surfaceName, surfaceToken] of Object.entries(SURFACES)) {
        it(`${schemeName}: ${variant} dot (${cls}) on ${surfaceName}`, () => {
          const fg = resolve1(cls, scheme);
          const bg = scheme.get(surfaceToken);
          expect(bg, `${surfaceToken} missing`).toBeDefined();
          expect(contrast(fg, bg as string)).toBeGreaterThanOrEqual(3);
        });
      }
    }

    // loadStatusAccentClass paints a solid rail on the week card and a dot on
    // the kanban column header. Same 3:1 floor, and the reason the default case
    // is no longer `bg-muted-foreground/40`: an alpha composite of that token
    // lands at 1.78:1 on the light canvas (DEFECT_LOG C-23).
    for (const status of ["InTransit", "Delivered", "Pending", "Cancelled", null]) {
      it(`${schemeName}: accent rail for ${status ?? "unknown"} clears the floor on every surface`, () => {
        const cls = loadStatusAccentClass(status);
        expect(cls, "accent classes must be solid — an alpha composite is not measured here").not.toMatch(/\//);
        const fg = resolve1(cls, scheme);
        for (const surfaceToken of Object.values(SURFACES)) {
          const bg = scheme.get(surfaceToken) as string;
          expect(contrast(fg, bg)).toBeGreaterThanOrEqual(3);
        }
      });
    }
  }

  it("info and neutral resolve to one value — R2 retired info as a hue", () => {
    // Not a preference: this asserts the CURRENT state so the collapse cannot
    // be un-noticed. If info earns a hue back in the token file, this reddens
    // and STATUS_DOT_COLOR_CLASS's comment plus the status-colors.ts ruling
    // both have to be revisited rather than silently drifting out of date.
    for (const [, scheme] of SCHEMES) {
      expect(scheme.get("--haulspan-semantic-color-feedback-info-base")).toBe(
        scheme.get("--haulspan-semantic-color-text-secondary")
      );
    }
  });
});

describe("warning text contrast (WCAG 1.4.3 text, >= 4.5:1)", () => {
  for (const [schemeName, scheme] of SCHEMES) {
    for (const [surfaceName, surfaceToken] of Object.entries(WARNING_TEXT_SURFACES)) {
      it(`${schemeName}: warning text clears AA on ${surfaceName}`, () => {
        const foreground = scheme.get(
          "--haulspan-semantic-color-feedback-warning-base"
        );
        const background = scheme.get(surfaceToken);
        expect(foreground).toBeDefined();
        expect(background).toBeDefined();
        expect(contrast(foreground!, background!)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});
