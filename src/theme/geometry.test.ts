import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { HAULSPAN_GEOMETRY } from "./geometry";
import { darkConfig, lightConfig } from "./tokens";

describe("Haulspan desktop geometry", () => {
  it("keeps every visual dimension on the 4px operating grid", () => {
    const dimensions = [
      ...Object.values(HAULSPAN_GEOMETRY.control),
      ...Object.values(HAULSPAN_GEOMETRY.icon),
      ...Object.values(HAULSPAN_GEOMETRY.spacing),
      ...Object.values(HAULSPAN_GEOMETRY.radius),
      ...Object.values(HAULSPAN_GEOMETRY.table),
      ...Object.values(HAULSPAN_GEOMETRY.shell),
    ];

    for (const dimension of dimensions) {
      expect(dimension % 4, `${dimension}px must align to the 4px grid`).toBe(0);
    }
  });

  it("keeps product controls and action icons out of the former micro scale", () => {
    expect(HAULSPAN_GEOMETRY.control.compact).toBeGreaterThanOrEqual(32);
    expect(HAULSPAN_GEOMETRY.control.standard).toBe(40);
    expect(HAULSPAN_GEOMETRY.icon.standard).toBe(20);
    expect(HAULSPAN_GEOMETRY.icon.prominent).toBe(24);
  });

  it("keeps the CSS geometry variables synchronized", () => {
    const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).toContain(`--control-height-compact: ${HAULSPAN_GEOMETRY.control.compact}px;`);
    expect(css).toContain(`--control-height-standard: ${HAULSPAN_GEOMETRY.control.standard}px;`);
    expect(css).toContain(`--control-height-large: ${HAULSPAN_GEOMETRY.control.large}px;`);
    expect(css).toContain(`--icon-size-standard: ${HAULSPAN_GEOMETRY.icon.standard}px;`);
    expect(css).toContain(`--icon-size-prominent: ${HAULSPAN_GEOMETRY.icon.prominent}px;`);
    expect(css).toContain(
      `--shell-topbar-content-height: ${HAULSPAN_GEOMETRY.shell.topbarMinHeight}px;`
    );
    expect(css).toContain("env(safe-area-inset-top, 0px) + 1px");
    expect(css).toContain("min-width: var(--icon-size-compact)");
    expect(css).toContain("min-height: var(--icon-size-compact)");
    expect(css).toContain(".haulspan-page-frame");
    expect(css).toContain("var(--spacing-gutter)");
    expect(css).toContain("var(--spacing-page-y)");
    expect(css).not.toMatch(/var\(--(?:layout-page-max|space-gutter|space-page-y)\)/);
  });

  /**
   * SPACING IS DECOUPLED FROM THE READABILITY ROOT.
   *
   * `html { font-size: 106.25% }` is a deliberate TYPE decision (owner feedback
   * 2026-07-06) and stays. But Tailwind v4 builds every spacing utility as
   * `calc(var(--spacing) * N)` — measured against the installed tailwindcss
   * 4.2.2 compiler for the padding, margin, gap, width, height, size, space,
   * min-height, inset, translate, text-indent and scroll-margin families — so
   * while `--spacing` was the stock `0.25rem` the app's geometry landed on
   * 4.25px multiples
   * (px-4 = 17px, p-6 = 25.5px), 1.5px off Ant Design's px-authored tokens
   * (src/theme/tokens.ts Card `bodyPadding: 24`) and off the 4px operating grid
   * this file's other tests enforce.
   *
   * These assert the PROPERTY, not a list of known token names (C-62): the
   * spacing tokens are DISCOVERED from globals.css, so a newly added
   * `--spacing-*` role token authored in rem fails here, and so does any future
   * refactor that quietly restores `--spacing: 0.25rem`. The converse is
   * guarded too — type tokens must STAY rem, so a "convert everything to px"
   * sweep cannot silently delete the readability scale.
   */
  describe("spacing/type decoupling", () => {
    const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");
    const declarations = (namePattern: RegExp): Array<[string, string]> =>
      [...css.matchAll(/^\s*(--[a-z0-9-]+)\s*:\s*([^;]+);/gim)]
        .map(([, name, value]): [string, string] => [name, value.trim()])
        .filter(([name]) => namePattern.test(name));

    it("pins the Tailwind spacing base and every layout-role token to integer px on the 4px grid", () => {
      const spacing = declarations(/^--spacing(-|$)/);

      // Discovery must actually be finding things, including the base itself.
      expect(spacing.map(([name]) => name)).toContain("--spacing");
      expect(spacing.length).toBeGreaterThan(4);

      for (const [name, value] of spacing) {
        expect(value, `${name} must be a px literal, never rem/em/% — a relative unit re-couples geometry to the 106.25% readability root`).toMatch(
          /^\d+px$/
        );
        expect(
          Number.parseInt(value, 10) % 4,
          `${name} (${value}) must land on the 4px operating grid`
        ).toBe(0);
      }

      // The alignment this pin exists to buy: the card role token and Ant's own
      // Card body padding are now the same number, not 25.5 vs 24.
      expect(css).toContain("--spacing-card: 24px;");
      expect(lightConfig.components?.Card?.bodyPadding).toBe(24);
    });

    it("keeps type — font sizes, line heights, and the readability root — on rem", () => {
      const type = declarations(/^--(text|leading)-/);

      expect(type.map(([name]) => name)).toEqual(
        expect.arrayContaining(["--text-2xs", "--text-3xs", "--leading-5"])
      );

      for (const [name, value] of type) {
        expect(value, `${name} is a TYPE token and must scale with the root font size`).toMatch(
          /^\d*\.?\d+rem$/
        );
      }

      // `leading-<number>` is the one type property Tailwind derives from
      // --spacing; the pins above are what keep it off the px grid.
      expect(css).toMatch(/font-size:\s*10\d(?:\.\d+)?%;/);
    });

    it("keeps the shared page frame free of root-coupled lengths", () => {
      for (const rule of ["haulspan-page-frame", "haulspan-workspace-heading"]) {
        const block = css.match(new RegExp(`\\.${rule}\\s*\\{([^}]*)\\}`))?.[1];
        expect(block, `${rule} rule not found`).toBeTruthy();
        expect(block, `${rule} must express its gutter/rhythm in px, not rem`).not.toMatch(/rem/);
      }
    });
  });

  it("gives both Ant themes the same compact, standard, and large control ladder", () => {
    for (const config of [lightConfig, darkConfig]) {
      expect(config.token?.controlHeightSM).toBe(HAULSPAN_GEOMETRY.control.compact);
      expect(config.token?.controlHeight).toBe(HAULSPAN_GEOMETRY.control.standard);
      expect(config.token?.controlHeightLG).toBe(HAULSPAN_GEOMETRY.control.large);
      expect(config.components?.Button?.onlyIconSize).toBe(HAULSPAN_GEOMETRY.icon.standard);
      expect(config.components?.Button?.onlyIconSizeLG).toBe(HAULSPAN_GEOMETRY.icon.prominent);
      expect(config.components?.Button?.iconGap).toBe(HAULSPAN_GEOMETRY.spacing.iconText);
      expect(config.components?.Menu?.iconMarginInlineEnd).toBe(HAULSPAN_GEOMETRY.spacing.iconText);
      expect(config.components?.Menu?.itemHeight).toBe(HAULSPAN_GEOMETRY.shell.navigationItem);
      expect(config.components?.Table?.cellPaddingBlock).toBe(12);
    }
  });
});
