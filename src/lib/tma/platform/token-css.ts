/**
 * Web serializer for the portable Signal Lane token source.
 *
 * CSS syntax belongs at the platform boundary; `core/tokens.ts` intentionally
 * stores only unitless/structured values that React Native can consume too.
 */
import {
  tmaTokens,
  type RgbTriplet,
  type TmaColorTheme,
} from "../core/tokens";

function rgbValue(value: RgbTriplet): string {
  return value.join(" ");
}

function colorDeclarations(theme: TmaColorTheme): string[] {
  return [
    `  --tma-color-surface-dim: ${rgbValue(theme.surface.dim)};`,
    `  --tma-color-surface-canvas: ${rgbValue(theme.surface.canvas)};`,
    `  --tma-color-surface-container-lowest: ${rgbValue(theme.surface.containerLowest)};`,
    `  --tma-color-surface-container-low: ${rgbValue(theme.surface.containerLow)};`,
    `  --tma-color-surface-container: ${rgbValue(theme.surface.container)};`,
    `  --tma-color-surface-container-high: ${rgbValue(theme.surface.containerHigh)};`,
    `  --tma-color-surface-container-highest: ${rgbValue(theme.surface.containerHighest)};`,
    `  --tma-color-surface-bright: ${rgbValue(theme.surface.bright)};`,
    `  --tma-color-ink: ${rgbValue(theme.ink.primary)};`,
    `  --tma-color-ink-muted: ${rgbValue(theme.ink.muted)};`,
    `  --tma-color-ink-subtle: ${rgbValue(theme.ink.subtle)};`,
    `  --tma-color-ink-inverse: ${rgbValue(theme.ink.inverse)};`,
    `  --tma-color-signal-action: ${rgbValue(theme.signal.action)};`,
    `  --tma-color-signal-on-action: ${rgbValue(theme.signal.onAction)};`,
    `  --tma-color-signal-soft: ${rgbValue(theme.signal.soft)};`,
    `  --tma-color-signal-ink: ${rgbValue(theme.signal.ink)};`,
    `  --tma-color-success-solid: ${rgbValue(theme.success.solid)};`,
    `  --tma-color-success-soft: ${rgbValue(theme.success.soft)};`,
    `  --tma-color-success-ink: ${rgbValue(theme.success.ink)};`,
    `  --tma-color-danger-solid: ${rgbValue(theme.danger.solid)};`,
    `  --tma-color-danger-soft: ${rgbValue(theme.danger.soft)};`,
    `  --tma-color-danger-ink: ${rgbValue(theme.danger.ink)};`,
    `  --tma-color-warning-solid: ${rgbValue(theme.warning.solid)};`,
    `  --tma-color-warning-soft: ${rgbValue(theme.warning.soft)};`,
    `  --tma-color-warning-ink: ${rgbValue(theme.warning.ink)};`,
    `  --tma-color-outline: ${rgbValue(theme.outline)};`,
    `  --tma-color-input-outline: ${rgbValue(theme.inputOutline)};`,
  ];
}

function themeBlock(
  selector: string,
  theme: TmaColorTheme,
  scheme: "light" | "dark"
): string {
  return [
    `${selector} {`,
    `  color-scheme: ${scheme};`,
    ...colorDeclarations(theme),
    "}",
  ].join("\n");
}

function typeDeclarations(): string[] {
  return Object.entries(tmaTokens.typography.scale).flatMap(([name, value]) => [
    `  --tma-type-${name}-size: ${value.size}px;`,
    `  --tma-type-${name}-line: ${value.lineHeight}px;`,
    `  --tma-type-${name}-weight: ${value.weight};`,
    `  --tma-type-${name}-tracking: ${value.trackingRatio}em;`,
  ]);
}

function typeRule(
  selectors: readonly string[],
  tokenName: keyof typeof tmaTokens.typography.scale,
  includeWeight = true,
  includeTracking = true
): string[] {
  const declarations = [
    `  font-size: var(--tma-type-${tokenName}-size);`,
    `  line-height: var(--tma-type-${tokenName}-line);`,
    ...(includeWeight
      ? [`  font-weight: var(--tma-type-${tokenName}-weight);`]
      : []),
    ...(includeTracking
      ? [`  letter-spacing: var(--tma-type-${tokenName}-tracking);`]
      : []),
  ];
  return [`${selectors.join(",\n")} {`, ...declarations, "}", ""];
}

function typeScaleRules(): string[] {
  const semanticRules = (
    Object.keys(tmaTokens.typography.scale) as Array<
      keyof typeof tmaTokens.typography.scale
    >
  ).flatMap((name) =>
    typeRule(
      [`.tma-root .tma-type-${name.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)}`],
      name
    )
  );

  return [
    "/* Semantic type roles plus scoped Tailwind compatibility. Existing TMA",
    " * markup may keep familiar size utilities, but their rendered metrics come",
    " * from Signal Lane rather than Tailwind's default scale. */",
    ...semanticRules,
    ...typeRule([".tma-root .text-xs"], "label", false, false),
    ...typeRule([".tma-root .text-sm"], "bodySmall", false),
    ...typeRule([".tma-root .text-base"], "body", false),
    ...typeRule(
      [".tma-root .text-lg", ".tma-root .text-xl"],
      "title",
      false
    ),
    ...typeRule([".tma-root .text-2xl"], "display", false),
    ...typeRule([".tma-root .text-3xl"], "hero", false),
  ];
}

function fontStack(families: readonly string[]): string {
  return families
    .map((family) => (/[\s"]/u.test(family) ? JSON.stringify(family) : family))
    .join(", ");
}

function easingCss(points: readonly number[]): string {
  return `cubic-bezier(${points.join(", ")})`;
}

function shadowCss(shadow: (typeof tmaTokens.elevation)[keyof typeof tmaTokens.elevation]): string {
  const { offsetX, offsetY, blur, spread, color, opacity } = shadow;
  return `${offsetX}px ${offsetY}px ${blur}px ${spread}px rgb(${rgbValue(color)} / ${opacity})`;
}

export function generateTmaTokenCss(): string {
  const light = tmaTokens.color.light;
  const dark = tmaTokens.color.dark;

  return [
    "/* AUTO-GENERATED by npm run generate:tma-tokens.",
    " * Source: src/lib/tma/core/tokens.ts. Do not edit this file directly.",
    " * Signal rationing: --tma-color-signal-action is the ONLY primary-action fill;",
    " * green means money-in/verified/delivered; red means damage/exception.",
    " */",
    "",
    themeBlock(".tma-root", light, "light"),
    "",
    "@media (prefers-color-scheme: dark) {",
    themeBlock("  .tma-root:not([data-tma-theme])", dark, "dark"),
    "}",
    "",
    themeBlock(
      '.tma-root.tma-dark, .tma-root[data-tma-theme="dark"]',
      dark,
      "dark"
    ),
    "",
    themeBlock(
      '.tma-root.tma-light, .tma-root[data-tma-theme="light"]',
      light,
      "light"
    ),
    "",
    ".tma-root {",
    `  --tma-font-sans: ${fontStack(tmaTokens.typography.family.sans)};`,
    `  --tma-font-mono: ${fontStack(tmaTokens.typography.family.mono)};`,
    ...typeDeclarations(),
    ...Object.entries(tmaTokens.spacing).map(
      ([name, value]) => `  --tma-space-${name}: ${value}px;`
    ),
    `  --tma-radius-control: ${tmaTokens.radius.control}px;`,
    `  --tma-radius-card: ${tmaTokens.radius.card}px;`,
    `  --tma-radius-surface: ${tmaTokens.radius.card}px;`,
    `  --tma-radius-hero: ${tmaTokens.radius.hero}px;`,
    `  --tma-radius-pill: ${tmaTokens.radius.pill}px;`,
    `  --tma-duration-fast: ${tmaTokens.motion.fastMs}ms;`,
    `  --tma-duration-base: ${tmaTokens.motion.baseMs}ms;`,
    `  --tma-ease-standard: ${easingCss(tmaTokens.motion.easingControlPoints)};`,
    `  --tma-shadow-subtle: ${shadowCss(tmaTokens.elevation.subtle)};`,
    `  --tma-shadow-soft: ${shadowCss(tmaTokens.elevation.raised)};`,
    `  --tma-touch-target-min: ${tmaTokens.layout.touchTargetMin}px;`,
    `  --tma-content-max: ${tmaTokens.layout.contentMax}px;`,
    "",
    "  /* Telegram themeParams may set the --tma-theme-* inputs at runtime.",
    "   * Dispatch Blue remains product-owned so the next action never changes meaning. */",
    "  --tma-bg: var(--tma-theme-bg, rgb(var(--tma-color-surface-container-lowest) / 1));",
    "  --tma-text: var(--tma-theme-text, rgb(var(--tma-color-ink) / 1));",
    "  --tma-hint: var(--tma-theme-hint, rgb(var(--tma-color-ink-muted) / 1));",
    "  --tma-link: rgb(var(--tma-color-signal-ink) / 1);",
    "  --tma-button: rgb(var(--tma-color-signal-action) / 1);",
    "  --tma-button-text: rgb(var(--tma-color-signal-on-action) / 1);",
    "  --tma-secondary-bg: var(--tma-theme-canvas, rgb(var(--tma-color-surface-canvas) / 1));",
    "  --tma-section-bg: var(--tma-theme-section, rgb(var(--tma-color-surface-container-lowest) / 1));",
    "  --tma-accent-text: rgb(var(--tma-color-signal-ink) / 1);",
    "  --tma-destructive-text: rgb(var(--tma-color-danger-solid) / 1);",
    "  --tma-success-fill: rgb(var(--tma-color-success-solid) / 1);",
    "  --tma-accent-soft: rgb(var(--tma-color-signal-soft) / 1);",
    "  --tma-accent-soft-strong: rgb(var(--tma-color-signal-soft) / 0.78);",
    "  --tma-success-soft: rgb(var(--tma-color-success-soft) / 1);",
    "  --tma-danger-soft: rgb(var(--tma-color-danger-soft) / 1);",
    "  --tma-focus-ring: rgb(var(--tma-color-signal-action) / 1);",
    "  --tma-chip-pending-bg: rgb(var(--tma-color-surface-container-high) / 1);",
    "  --tma-chip-pending-border: rgb(var(--tma-color-outline) / 0.7);",
    "  --tma-chip-success-text: rgb(var(--tma-color-success-ink) / 1);",
    "  --tma-chip-danger-text: rgb(var(--tma-color-danger-ink) / 1);",
    "  --tma-chip-accent-text: rgb(var(--tma-color-signal-ink) / 1);",
    "  --tma-separator: rgb(var(--tma-color-outline) / 0.34);",
    "",
    "  /* Scope the shared inspection primitives to Telegram's actual scheme.",
    "   * This prevents next-themes/OS state from leaking into the Mini App. */",
    "  --background: var(--tma-secondary-bg);",
    "  --foreground: var(--tma-text);",
    "  --card: var(--tma-section-bg);",
    "  --card-foreground: var(--tma-text);",
    "  --popover: var(--tma-section-bg);",
    "  --popover-foreground: var(--tma-text);",
    "  --primary: var(--tma-button);",
    "  --primary-hover: var(--tma-button);",
    "  --primary-foreground: var(--tma-button-text);",
    "  --secondary: rgb(var(--tma-color-surface-container) / 1);",
    "  --secondary-foreground: var(--tma-text);",
    "  --muted: rgb(var(--tma-color-surface-container-high) / 1);",
    "  --muted-foreground: var(--tma-hint);",
    "  --accent: rgb(var(--tma-color-signal-soft) / 1);",
    "  --accent-foreground: rgb(var(--tma-color-signal-ink) / 1);",
    "  --destructive: rgb(var(--tma-color-danger-solid) / 1);",
    "  --destructive-foreground: rgb(var(--tma-color-ink-inverse) / 1);",
    "  --border: rgb(var(--tma-color-outline) / 0.78);",
    "  --border-strong: rgb(var(--tma-color-outline) / 1);",
    "  --input: rgb(var(--tma-color-input-outline) / 1);",
    "  --ring: var(--tma-focus-ring);",
    "  --success: rgb(var(--tma-color-success-ink) / 1);",
    "  --success-bg: rgb(var(--tma-color-success-soft) / 1);",
    "  --success-fill: rgb(var(--tma-color-success-solid) / 1);",
    "  --warning: rgb(var(--tma-color-warning-ink) / 1);",
    "  --warning-bg: rgb(var(--tma-color-warning-soft) / 1);",
    "  --warning-fill: rgb(var(--tma-color-warning-solid) / 1);",
    "  --danger: rgb(var(--tma-color-danger-ink) / 1);",
    "  --danger-bg: rgb(var(--tma-color-danger-soft) / 1);",
    "  --danger-fill: rgb(var(--tma-color-danger-solid) / 1);",
    "  --info: rgb(var(--tma-color-signal-ink) / 1);",
    "  --info-bg: rgb(var(--tma-color-signal-soft) / 1);",
    "  --money-pos: rgb(var(--tma-color-success-ink) / 1);",
    "  --money-neg: rgb(var(--tma-color-danger-ink) / 1);",
    "}",
    "",
    ...typeScaleRules(),
    ".tma-root .tma-tabular,",
    ".tma-root .tma-money,",
    ".tma-root .tma-vin,",
    '.tma-root [data-tma-numeric="true"] {',
    "  font-variant-numeric: tabular-nums slashed-zero;",
    '  font-feature-settings: "tnum" 1, "zero" 1;',
    "}",
    "",
    "@media (prefers-reduced-motion: reduce) {",
    "  .tma-root {",
    "    --tma-duration-fast: 1ms;",
    "    --tma-duration-base: 1ms;",
    "  }",
    "}",
    "",
  ].join("\n");
}
