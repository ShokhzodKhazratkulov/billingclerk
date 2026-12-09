import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { converter, parse } from "culori";
import { describe, it, expect } from "vitest";
import { getDriverColor, getInitials, hashStringToIndex } from "./driver-colors";

const toRgb = converter("rgb");

function relativeLuminance(cssColor: string): number {
  const parsed = parse(cssColor);
  expect(parsed, `could not parse ${cssColor}`).toBeDefined();
  const rgb = toRgb(parsed!);
  expect(rgb, `could not convert ${cssColor} to RGB`).toBeDefined();

  const channels = [rgb!.r, rgb!.g, rgb!.b].map((channel) => {
    const clamped = Math.max(0, Math.min(1, channel));
    return clamped <= 0.04045
      ? clamped / 12.92
      : ((clamped + 0.055) / 1.055) ** 2.4;
  });

  return (
    0.2126 * channels[0]! +
    0.7152 * channels[1]! +
    0.0722 * channels[2]!
  );
}

function contrastRatio(foreground: string, background: string): number {
  const foregroundLuminance = relativeLuminance(foreground);
  const backgroundLuminance = relativeLuminance(background);
  const lighter = Math.max(foregroundLuminance, backgroundLuminance);
  const darker = Math.min(foregroundLuminance, backgroundLuminance);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("hashStringToIndex", () => {
  it("is deterministic — same input always maps to the same index", () => {
    const a = hashStringToIndex("driver_123", 8);
    const b = hashStringToIndex("driver_123", 8);
    expect(a).toBe(b);
  });

  it("stays within [0, modulo)", () => {
    for (const seed of ["a", "driver_1", "", "z".repeat(50), "🚚driver"]) {
      const idx = hashStringToIndex(seed, 8);
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThan(8);
    }
  });

  it("empty string still resolves to a valid index (5381 seed, unsigned)", () => {
    const idx = hashStringToIndex("", 8);
    expect(idx).toBe(5381 % 8);
  });

  it("different seeds commonly land on different slots (not a constant hash)", () => {
    const seeds = ["drv_1", "drv_2", "drv_3", "drv_4", "drv_5", "drv_6", "drv_7", "drv_8"];
    const indices = new Set(seeds.map((s) => hashStringToIndex(s, 8)));
    // Not a strict guarantee (hash collisions are legal), but a constant
    // function would collapse this to size 1 — catches a broken hash.
    expect(indices.size).toBeGreaterThan(1);
  });
});

describe("getDriverColor", () => {
  it("is stable for a given seed across repeated calls", () => {
    const first = getDriverColor("driver_abc");
    const second = getDriverColor("driver_abc");
    expect(second).toEqual(first);
  });

  it("returns a bg/fg pair from the in-system token palette (no raw hex)", () => {
    const color = getDriverColor("driver_xyz");
    expect(color.bg).toMatch(/^bg-chart-[1-8]$/);
    expect(color.fg).toMatch(/^text-(?:white|black)(?: dark:text-(?:white|black))?$/);
  });

  it("keeps every palette slot WCAG-AA in both themes", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/app/globals.css"),
      "utf8"
    );
    const byBackground = new Map<string, ReturnType<typeof getDriverColor>>();
    for (let i = 0; i < 500 && byBackground.size < 8; i++) {
      const color = getDriverColor(`driver_${i}`);
      byBackground.set(color.bg, color);
    }

    for (let slot = 1; slot <= 8; slot++) {
      const color = byBackground.get(`bg-chart-${slot}`);
      expect(color, `palette slot ${slot} is unreachable`).toBeDefined();
      const backgrounds = [
        ...css.matchAll(new RegExp(`--chart-${slot}:\\s*([^;]+);`, "g")),
      ].map((match) => match[1]!.trim());
      expect(backgrounds).toHaveLength(2);

      const lightForeground = color!.fg.startsWith("text-white") ? "#FFFFFF" : "#000000";
      const darkForeground = color!.fg.includes("dark:text-black")
        ? "#000000"
        : color!.fg.includes("dark:text-white")
          ? "#FFFFFF"
          : lightForeground;
      expect(contrastRatio(lightForeground, backgrounds[0]!)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(darkForeground, backgrounds[1]!)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("uses all 8 extended chart hues, not just the original 5", () => {
    // Enough distinct seeds that every slot should be hit at least once —
    // guards against silently reverting to the 5-hue AVATAR_PALETTE.
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) seen.add(getDriverColor(`driver_${i}`).bg);
    expect(seen.size).toBe(8);
  });
});

describe("getInitials", () => {
  it("takes first+last initial for a multi-word name", () => {
    expect(getInitials("Jane Doe")).toBe("JD");
    expect(getInitials("Ravshan Nazarov")).toBe("RN");
  });

  it("takes the first two characters for a single-word name", () => {
    expect(getInitials("Cher")).toBe("CH");
    expect(getInitials("Bo")).toBe("BO");
    expect(getInitials("X")).toBe("X");
  });

  it("collapses a name with more than two words to first+last", () => {
    expect(getInitials("Mary Jane Watson")).toBe("MW");
  });

  it("returns empty string for empty/whitespace-only input", () => {
    expect(getInitials("")).toBe("");
    expect(getInitials("   ")).toBe("");
  });

  it("tolerates irregular whitespace between words", () => {
    expect(getInitials("  Jane   Doe  ")).toBe("JD");
  });

  it("uppercases regardless of input case", () => {
    expect(getInitials("jane doe")).toBe("JD");
    expect(getInitials("cher")).toBe("CH");
  });
});
