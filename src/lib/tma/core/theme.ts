import type { RgbTriplet, TmaColorTheme } from "./tokens";

const WCAG_TEXT_CONTRAST_MIN = 4.5;
const WCAG_NON_TEXT_CONTRAST_MIN = 3;

export interface RuntimeThemeInput {
  background?: string;
  text?: string;
  hint?: string;
  canvas?: string;
  section?: string;
}

export interface ResolvedRuntimeTheme {
  background: RgbTriplet;
  text: RgbTriplet;
  hint: RgbTriplet;
  canvas: RgbTriplet;
  section: RgbTriplet;
}

export function parseHexColor(value: string | undefined): RgbTriplet | null {
  if (!value) return null;
  const match = /^#([\da-f]{3}|[\da-f]{6})$/iu.exec(value.trim());
  if (!match) return null;
  const digits =
    match[1].length === 3
      ? [...match[1]].map((digit) => `${digit}${digit}`).join("")
      : match[1];
  return [
    Number.parseInt(digits.slice(0, 2), 16),
    Number.parseInt(digits.slice(2, 4), 16),
    Number.parseInt(digits.slice(4, 6), 16),
  ];
}

function linearChannel(channel: number): number {
  const normalized = channel / 255;
  return normalized <= 0.04045
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
}

function luminance([red, green, blue]: RgbTriplet): number {
  return (
    0.2126 * linearChannel(red) +
    0.7152 * linearChannel(green) +
    0.0722 * linearChannel(blue)
  );
}

export function contrastRatio(left: RgbTriplet, right: RgbTriplet): number {
  const lighter = Math.max(luminance(left), luminance(right));
  const darker = Math.min(luminance(left), luminance(right));
  return (lighter + 0.05) / (darker + 0.05);
}

function clearsTextContrast(
  foreground: RgbTriplet,
  backgrounds: readonly RgbTriplet[]
): boolean {
  return backgrounds.every(
    (background) =>
      contrastRatio(foreground, background) >= WCAG_TEXT_CONTRAST_MIN
  );
}

function readableColor(
  candidate: RgbTriplet | null,
  fallback: RgbTriplet,
  backgrounds: readonly RgbTriplet[]
): RgbTriplet | null {
  if (candidate && clearsTextContrast(candidate, backgrounds)) return candidate;
  if (clearsTextContrast(fallback, backgrounds)) return fallback;
  return null;
}

function preservesProductSignals(
  fallback: TmaColorTheme,
  backgrounds: readonly RgbTriplet[]
): boolean {
  return backgrounds.every(
    (background) =>
      contrastRatio(fallback.signal.ink, background) >=
        WCAG_TEXT_CONTRAST_MIN &&
      contrastRatio(fallback.signal.action, background) >=
        WCAG_NON_TEXT_CONTRAST_MIN &&
      contrastRatio(fallback.success.ink, background) >=
        WCAG_TEXT_CONTRAST_MIN &&
      contrastRatio(fallback.success.solid, background) >=
        WCAG_NON_TEXT_CONTRAST_MIN &&
      contrastRatio(fallback.danger.ink, background) >=
        WCAG_TEXT_CONTRAST_MIN &&
      contrastRatio(fallback.danger.solid, background) >=
        WCAG_NON_TEXT_CONTRAST_MIN &&
      contrastRatio(fallback.warning.ink, background) >=
        WCAG_TEXT_CONTRAST_MIN &&
      contrastRatio(fallback.warning.solid, background) >=
        WCAG_NON_TEXT_CONTRAST_MIN &&
      contrastRatio(fallback.inputOutline, background) >=
        WCAG_NON_TEXT_CONTRAST_MIN
  );
}

/**
 * Accept host colors only when both normal and muted text remain AA-readable
 * on every host-provided surface. Otherwise the entire surface set falls back
 * to the authored scheme, avoiding an incoherent half-host/half-product theme.
 */
export function resolveRuntimeTheme(
  input: RuntimeThemeInput,
  fallback: TmaColorTheme
): ResolvedRuntimeTheme {
  const candidateBackground = parseHexColor(input.background) ?? fallback.surface.containerLowest;
  const candidateCanvas = parseHexColor(input.canvas) ?? fallback.surface.canvas;
  const candidateSection =
    parseHexColor(input.section) ??
    parseHexColor(input.background) ??
    fallback.surface.containerLowest;
  const candidateSurfaces = [
    candidateBackground,
    candidateCanvas,
    candidateSection,
  ] as const;
  const mixedSurfaces = [
    ...candidateSurfaces,
    ...Object.values(fallback.surface),
  ];
  const candidateText = parseHexColor(input.text);
  const candidateHint = parseHexColor(input.hint);
  const text = readableColor(candidateText, fallback.ink.primary, mixedSurfaces);
  const hint = readableColor(candidateHint, fallback.ink.muted, mixedSurfaces);

  if (text && hint && preservesProductSignals(fallback, candidateSurfaces)) {
    return {
      background: candidateBackground,
      text,
      hint,
      canvas: candidateCanvas,
      section: candidateSection,
    };
  }

  const authoredSurfaces = Object.values(fallback.surface);
  return {
    background: fallback.surface.containerLowest,
    text:
      readableColor(candidateText, fallback.ink.primary, authoredSurfaces) ??
      fallback.ink.primary,
    hint:
      readableColor(candidateHint, fallback.ink.muted, authoredSurfaces) ??
      fallback.ink.muted,
    canvas: fallback.surface.canvas,
    section: fallback.surface.containerLowest,
  };
}
