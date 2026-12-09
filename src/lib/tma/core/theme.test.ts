import { describe, expect, it } from "vitest";
import { tmaTokens } from "./tokens";
import { contrastRatio, parseHexColor, resolveRuntimeTheme } from "./theme";

describe("runtime TMA theme resolution", () => {
  it("matches WCAG reference contrast values", () => {
    expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 8);
    expect(contrastRatio([64, 96, 128], [64, 96, 128])).toBeCloseTo(1, 8);
  });

  it.each([
    [" #AbC ", [170, 187, 204]],
    ["#00ff7F", [0, 255, 127]],
  ] as const)("parses supported hex color %s", (value, expected) => {
    expect(parseHexColor(value)).toEqual(expected);
  });

  it.each([undefined, "", "#12", "#abcd", "#ggg", "112233"] as const)(
    "rejects unsupported hex color %s",
    (value) => {
      expect(parseHexColor(value)).toBeNull();
    }
  );

  it("keeps a complete host theme when both text roles clear AA", () => {
    const theme = resolveRuntimeTheme(
      {
        background: "#090f19",
        text: "#f7f9fc",
        hint: "#b6c0ce",
        canvas: "#07101c",
        section: "#0f1f31",
      },
      tmaTokens.color.dark
    );

    expect(theme).toEqual({
      background: [9, 15, 25],
      text: [247, 249, 252],
      hint: [182, 192, 206],
      canvas: [7, 16, 28],
      section: [15, 31, 49],
    });
  });

  it("rejects an unreadable host surface set as one unit", () => {
    const fallback = tmaTokens.color.light;
    const theme = resolveRuntimeTheme(
      {
        background: "#ffffff",
        text: "#fefefe",
        hint: "#eeeeee",
        canvas: "#000000",
        section: "#ffffff",
      },
      fallback
    );

    expect(theme.background).toEqual(fallback.surface.containerLowest);
    expect(theme.canvas).toEqual(fallback.surface.canvas);
    expect(theme.section).toEqual(fallback.surface.containerLowest);
    expect(theme.text).toEqual(fallback.ink.primary);
    expect(theme.hint).toEqual(fallback.ink.muted);
  });

  it("rejects host surfaces that erase product-owned actions and focus", () => {
    const fallback = tmaTokens.color.light;
    const theme = resolveRuntimeTheme(
      {
        background: "#004fe1",
        text: "#ffffff",
        hint: "#ffffff",
        canvas: "#004fe1",
        section: "#004fe1",
      },
      fallback
    );

    expect(theme.background).toEqual(fallback.surface.containerLowest);
    expect(theme.canvas).toEqual(fallback.surface.canvas);
    expect(theme.section).toEqual(fallback.surface.containerLowest);
    for (const surface of [theme.background, theme.canvas, theme.section]) {
      expect(contrastRatio(fallback.signal.ink, surface)).toBeGreaterThanOrEqual(
        4.5
      );
      expect(
        contrastRatio(fallback.signal.action, surface)
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(fallback.inputOutline, surface)
      ).toBeGreaterThanOrEqual(3);
    }
  });

  it("rejects host surfaces that erase semantic status colors", () => {
    const fallback = tmaTokens.color.light;
    const theme = resolveRuntimeTheme(
      {
        background: "#10c884",
        text: "#000000",
        hint: "#000000",
        canvas: "#10c884",
        section: "#10c884",
      },
      fallback
    );

    expect(theme.background).toEqual(fallback.surface.containerLowest);
    expect(theme.canvas).toEqual(fallback.surface.canvas);
    expect(theme.section).toEqual(fallback.surface.containerLowest);
    for (const surface of [theme.background, theme.canvas, theme.section]) {
      for (const semantic of [
        fallback.success,
        fallback.danger,
        fallback.warning,
      ]) {
        expect(contrastRatio(semantic.ink, surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(semantic.solid, surface)).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("rejects a host hint that disappears on authored tonal surfaces", () => {
    const fallback = tmaTokens.color.light;
    const theme = resolveRuntimeTheme(
      {
        background: "#ffffff",
        text: "#000000",
        hint: "#707579",
        canvas: "#ffffff",
        section: "#ffffff",
      },
      fallback
    );

    expect(theme.hint).toEqual(fallback.ink.muted);
    expect(
      contrastRatio(theme.hint, fallback.surface.containerHigh)
    ).toBeGreaterThanOrEqual(4.5);
  });

  it.each(["light", "dark"] as const)(
    "returns AA text pairs for a hostile %s host theme",
    (scheme) => {
      const theme = resolveRuntimeTheme(
        {
          background: scheme === "dark" ? "#000000" : "#ffffff",
          text: scheme === "dark" ? "#050505" : "#fafafa",
          hint: scheme === "dark" ? "#111111" : "#eeeeee",
          canvas: scheme === "dark" ? "#020202" : "#fefefe",
          section: scheme === "dark" ? "#030303" : "#fdfdfd",
        },
        tmaTokens.color[scheme]
      );

      for (const surface of [theme.background, theme.canvas, theme.section]) {
        expect(contrastRatio(theme.text, surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(theme.hint, surface)).toBeGreaterThanOrEqual(4.5);
      }
    }
  );
});
