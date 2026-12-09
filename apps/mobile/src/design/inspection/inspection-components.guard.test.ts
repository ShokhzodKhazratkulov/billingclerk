import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Source guard for `SyncStatusBanner` (panel round-2, P6): this package runs
 * vitest in a `node` environment with no React renderer, so the property
 * that mattered — the title wrapping to two jumbo lines at accessibility
 * sizes and out-shouting the screen headline above it — can only be pinned
 * by asserting the clamp is actually wired to the Text elements that render
 * it, not merely present somewhere in the file.
 *
 * Comments stripped first so this file's own prose can't satisfy a naive
 * string-contains check.
 */
const CODE = readFileSync(
  path.join(
    path.dirname(new URL(import.meta.url).pathname),
    'inspection-components.tsx'
  ),
  'utf8'
)
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/.*$/gm, '');

describe('SyncStatusBanner title/subtitle are clamped under accessibility scaling', () => {
  // `syncTitle`/`syncDetail` migrated off local 12/10 literals to the
  // canonical `label` (13) / `micro` (11) roles (§F composition rebuild) —
  // the multipliers below were recalibrated with them: 15/13 ≈ 1.15,
  // 15/11 ≈ 1.36, both still landing at or under `mobileTypography.body`
  // (15) at max scale.
  it('caps the title Text at or under body scale (fontSize 13 * 1.15 ≈ 14.95, body is 15)', () => {
    const titleBlock = CODE.slice(
      CODE.indexOf('styles.syncCopy'),
      CODE.indexOf('styles.syncDetail')
    );
    expect(titleBlock).toContain('styles.syncTitle');
    expect(titleBlock).toMatch(/maxFontSizeMultiplier=\{1\.15\}/);
  });

  it('caps the subtitle Text at or under body scale (fontSize 11 * 1.35 ≈ 14.85, body is 15)', () => {
    // The subtitle Text opens AFTER the title's own content (`maxFontSizeMultiplier`
    // precedes `style={[styles.syncDetail, ...`), so the slice has to start
    // past the title's closing content, not at `styles.syncDetail` itself.
    const titleContentEnd =
      CODE.indexOf('{presentation.title}') + '{presentation.title}'.length;
    const subtitleBlock = CODE.slice(titleContentEnd, CODE.indexOf('onSync &&'));
    expect(subtitleBlock).toContain('styles.syncDetail');
    expect(subtitleBlock).toMatch(/maxFontSizeMultiplier=\{1\.35\}/);
  });
});

describe('D2-1: the banner takes its tone from the contract, never a local map', () => {
  it('resolves its container through containerFor, so fill and ink cannot disagree', () => {
    expect(CODE).toContain("containerFor(palette, presentation.tone)");
    // The hand-written map that painted the durable-first default amber and
    // titled a failed send "Sync needs attention" over "Signed and saved."
    // The assertion is file-wide on purpose: `EvidenceGrid`'s own tile map in
    // this file carried the identical "queued is amber" defect.
    expect(CODE).not.toContain('palette.warning');
    expect(CODE).not.toContain('Sync needs attention');
  });

  it('derives every state from syncBannerPresentation', () => {
    expect(CODE).toContain('syncBannerPresentation(');
    expect(CODE).toContain('presentation.icon');
    expect(CODE).toContain('presentation.title');
  });
});

describe('D2-2: the remedy is a real control with status-derived words', () => {
  it('renders a FieldAction, not muted micro text on a chip', () => {
    const banner = CODE.slice(
      CODE.indexOf('syncActionOffered(status)'),
      CODE.indexOf('export function StoredSignature')
    );
    expect(banner).toContain('<FieldAction');
    expect(banner).toContain('tone="secondary"');
    expect(banner).toContain('syncButtonLabel(');
  });

  it('hardcodes no remedy label anywhere', () => {
    expect(CODE).not.toContain('Retry evidence sync');
    expect(CODE).not.toContain('>Sync<');
  });
});

describe('D2-1: StoredSignature shows the signature, not a green promise', () => {
  it('spends no success hue on evidence that has not left the phone', () => {
    const stored = CODE.slice(CODE.indexOf('export function StoredSignature'));
    expect(stored).not.toContain('successSoft');
    expect(stored).not.toContain('palette.success');
  });

  it('renders the captured image — the legal artifact — and when it was taken', () => {
    const stored = CODE.slice(CODE.indexOf('export function StoredSignature'));
    expect(stored).toContain('source={imageUri}');
    expect(stored).toContain('signedAtLabel(signedAt)');
    expect(stored).toContain('<StatusIndicator');
  });
});
