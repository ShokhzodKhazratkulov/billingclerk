import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * COMPOSITION_SPEC.md §8 (rhythm) plus the three other structural invariants
 * the same section calls out as "guardable": at most one overline per
 * screen, at most one `ScreenIdentityHeader` per screen, and no
 * `containerFor`-tinted View nested inside another one (card-in-card).
 *
 * Source-scan guards, same idiom as `typography-guard.test.ts` /
 * `signal-tone.guard.test.ts`: comments stripped first — a guard that
 * matches its own explaining comment protects nothing — default-enforced
 * for every screen in scope, and `LEGACY_EXEMPT_*` is a narrow, MEASURED
 * carve-out for a violation that predates this guard, never a place to
 * hide a new one. Every exemption below was found by running this file's
 * own detection function against the real tree and reading the flagged
 * site, not guessed.
 *
 * Scope is `src/screens/*-screen.tsx` — the actual routed screens, not
 * every helper/content component under `src/screens` (e.g.
 * `inspection-step-content.tsx`, `pti-item-row.tsx`) which are never
 * themselves "a screen" in the spec's sense. Two screens split their
 * `StyleSheet.create` into a sibling `*.styles.ts` file
 * (`inspection-screen.tsx`, `guided-inspection-camera-screen.tsx`) — those
 * are read together with their screen, or a style key defined on the far
 * side of the split would be invisible to a single-file scan.
 */

const HERE = path.dirname(new URL(import.meta.url).pathname);

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

function screenFiles(): { relative: string; source: string }[] {
  return readdirSync(HERE)
    .filter((entry) => /-screen\.tsx$/.test(entry))
    .sort()
    .map((entry) => {
      const stylesSibling = entry.replace(/\.tsx$/, '.styles.ts');
      let source = readFileSync(path.join(HERE, entry), 'utf8');
      if (existsSync(path.join(HERE, stylesSibling))) {
        source += '\n' + readFileSync(path.join(HERE, stylesSibling), 'utf8');
      }
      return { relative: entry, source: stripComments(source) };
    });
}

// Finds `identifier: { ... }` style-object literals via balanced-brace
// scanning, the same shape `typography-guard.test.ts` uses (object values can
// contain their own braces, e.g. `fontVariant: ['tabular-nums']`, so a
// non-greedy regex would close early).
function styleObjects(source: string): { key: string; body: string }[] {
  const found: { key: string; body: string }[] = [];
  const pattern = /([A-Za-z0-9_]+)\s*:\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    const key = match[1];
    let depth = 0;
    let i = match.index + match[0].length - 1;
    const start = i;
    for (; i < source.length; i += 1) {
      if (source[i] === '{') depth += 1;
      else if (source[i] === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    found.push({ key, body: source.slice(start + 1, i) });
  }
  return found;
}

// ---------------------------------------------------------------------------
// §8 literal rhythm: no numeric paddingHorizontal/paddingBottom in a style
// object keyed exactly `content` or `container` — those must resolve through
// `mobileLayout.screenGutter` / `mobileLayout.bottomClearance`.
// ---------------------------------------------------------------------------

function rhythmLiteralOffenders(source: string): string[] {
  const offenders: string[] = [];
  for (const { key, body } of styleObjects(source)) {
    if (key !== 'content' && key !== 'container') continue;
    for (const propMatch of body.matchAll(
      /\b(paddingHorizontal|paddingBottom)\s*:\s*[0-9]+(\.[0-9]+)?\b/g
    )) {
      offenders.push(`${key}.${propMatch[1]}`);
    }
  }
  return offenders;
}

// pti-success-screen.tsx's `content` style used to carry `paddingHorizontal:
// 18` / `paddingBottom: 140` as bare literals — fixed in WP-7 (now
// `mobileLayout.screenGutter` / `mobileLayout.bottomClearance`, the same
// form every other migrated screen uses). Nothing left to exempt.
const RHYTHM_LEGACY_EXEMPT = new Set<string>();

// ---------------------------------------------------------------------------
// §4: at most one uppercase overline per screen. `overline` and its three
// migration aliases (`instrumentLabel`/`microLabel`/`tinyLabel`, all the
// SAME object reference per foundation.ts) all count.
// ---------------------------------------------------------------------------

const OVERLINE_ROLES = ['overline', 'instrumentLabel', 'microLabel', 'tinyLabel'];

function overlineSiteCount(source: string): number {
  const overlineKeys = new Set<string>();
  for (const { key, body } of styleObjects(source)) {
    if (OVERLINE_ROLES.some((role) => new RegExp(`\\.\\.\\.mobileTypography\\.${role}\\b`).test(body))) {
      overlineKeys.add(key);
    }
  }
  let count = 0;
  for (const tagMatch of source.matchAll(/<Text\b[\s\S]*?>/g)) {
    const tag = tagMatch[0];
    if (OVERLINE_ROLES.some((role) => tag.includes(`mobileTypography.${role}`))) {
      count += 1;
      continue;
    }
    for (const key of overlineKeys) {
      if (new RegExp(`\\bstyles\\.${key}\\b`).test(tag)) {
        count += 1;
        break;
      }
    }
  }
  return count;
}

// office-money-screen.tsx used to render TWO overlines at once ("OPEN
// RECEIVABLES" over the hero, "COLLECTED THIS MONTH" over the secondary
// stat) — fixed in WP-6 (the secondary stat's label is now `sectionTitle`,
// sentence case, the same treatment inspection-step-content.tsx uses).
// Nothing left to exempt: every screen in scope holds to one overline.
const OVERLINE_LEGACY_EXEMPT = new Set<string>();

// ---------------------------------------------------------------------------
// §1: at most one `ScreenIdentityHeader` per screen.
// ---------------------------------------------------------------------------

function screenIdentityHeaderCount(source: string): number {
  return [...source.matchAll(/<ScreenIdentityHeader\b/g)].length;
}

// pti-checklist-screen.tsx used to render `<ScreenIdentityHeader>` in TWO
// mutually exclusive early returns ("no active rig assigned" / "select rig"),
// which a textual scan cannot tell from two headers on one screen. The screen
// is gone — `pti-walk-screen.tsx` replaced it in the PTI redesign — and its
// successor renders the two states through ONE `PtiEquipmentGate` helper with
// a single header inside, so there is nothing left to disclose.
const HEADER_LEGACY_EXEMPT = new Set<string>();

// ---------------------------------------------------------------------------
// §0/§4: no `containerFor`-tinted View nested inside another one
// (card-in-card). Detected structurally: find every `<View` (non-self-
// closing) whose own opening tag references a `containerFor(...)`-derived
// identifier's `.fill` (or an inline `containerFor(...).fill`) as a style,
// find that tag's matching `</View>` by tracking View nesting depth, and
// check whether another such tinted View opens inside that span.
// ---------------------------------------------------------------------------

function containerForIdentifiers(source: string): string[] {
  return [...source.matchAll(/const\s+(\w+)\s*=\s*containerFor\(/g)].map((m) => m[1]);
}

function tintedViewNestingOffenders(source: string): string[] {
  const identifiers = containerForIdentifiers(source);
  if (identifiers.length === 0 && !source.includes('containerFor(')) return [];
  const isTinted = (tag: string) =>
    identifiers.some((id) => new RegExp(`\\b${id}\\.fill\\b`).test(tag)) ||
    /containerFor\([^)]*\)\.fill\b/.test(tag);

  // Tokenize into open (`<View`, not self-closing), self-close (`<View...
  // />`), and close (`</View>`) tags, each carrying its tag text and index.
  const tokens: { kind: 'open' | 'close'; tinted: boolean; index: number }[] = [];
  const tagPattern = /<View\b[\s\S]*?>|<\/View>/g;
  let match: RegExpExecArray | null;
  while ((match = tagPattern.exec(source))) {
    const tag = match[0];
    if (tag === '</View>') {
      tokens.push({ kind: 'close', tinted: false, index: match.index });
    } else if (tag.endsWith('/>')) {
      // Self-closing: never a nesting parent, irrelevant to this scan.
    } else {
      tokens.push({ kind: 'open', tinted: isTinted(tag), index: match.index });
    }
  }

  const offenders: string[] = [];
  // Stack of open-View tint states; a tinted View opening while another
  // tinted View is already on the stack is the card-in-card violation.
  const stack: boolean[] = [];
  for (const token of tokens) {
    if (token.kind === 'open') {
      if (token.tinted && stack.some(Boolean)) {
        offenders.push(`containerFor-tinted View opens at offset ${token.index} inside another one`);
      }
      stack.push(token.tinted);
    } else {
      stack.pop();
    }
  }
  return offenders;
}

const NESTING_LEGACY_EXEMPT = new Set<string>();

// ---------------------------------------------------------------------------
// Fixtures proving each detector actually fires, per file's own text — not
// asserted against real screen source, so no LEGACY_EXEMPT interacts with
// these. Kept deliberately small and self-contained.
// ---------------------------------------------------------------------------

describe('detector self-test: each rule actually fires on a broken fixture', () => {
  it('rhythm: flags a literal paddingHorizontal/paddingBottom on a content/container key', () => {
    const broken = `
      const styles = StyleSheet.create({
        content: { paddingHorizontal: 18, paddingBottom: 140, gap: mobileLayout.sectionGap },
      });
    `;
    expect(rhythmLiteralOffenders(broken)).toEqual(['content.paddingHorizontal', 'content.paddingBottom']);

    const clean = `
      const styles = StyleSheet.create({
        content: {
          paddingHorizontal: mobileLayout.screenGutter,
          paddingBottom: mobileLayout.bottomClearance,
        },
      });
    `;
    expect(rhythmLiteralOffenders(clean)).toEqual([]);
  });

  it('overline: flags a second overline-styled Text on one screen', () => {
    const broken = `
      const styles = StyleSheet.create({
        eyebrow: { ...mobileTypography.overline },
        secondEyebrow: { ...mobileTypography.overline },
      });
      function Screen() {
        return (
          <View>
            <Text style={[styles.eyebrow, { color: c.faint }]}>ONE</Text>
            <Text style={[styles.secondEyebrow, { color: c.faint }]}>TWO</Text>
          </View>
        );
      }
    `;
    expect(overlineSiteCount(broken)).toBe(2);

    const clean = broken.replace(
      '<Text style={[styles.secondEyebrow, { color: c.faint }]}>TWO</Text>',
      '<Text style={[styles.sectionTitle, { color: c.ink }]}>TWO</Text>'
    );
    expect(overlineSiteCount(clean)).toBe(1);
  });

  it('header: flags two co-rendered ScreenIdentityHeaders', () => {
    const broken = `
      function Screen() {
        return (
          <View>
            <ScreenIdentityHeader title="One" />
            <ScreenIdentityHeader title="Two" />
          </View>
        );
      }
    `;
    expect(screenIdentityHeaderCount(broken)).toBe(2);
  });

  it('containerFor nesting: flags one tinted View opening inside another', () => {
    const broken = `
      function Card() {
        const outerSignal = containerFor(palette, 'warning');
        const innerSignal = containerFor(palette, 'danger');
        return (
          <View style={{ backgroundColor: outerSignal.fill }}>
            <View style={{ backgroundColor: innerSignal.fill }}>
              <Text>nested tint</Text>
            </View>
          </View>
        );
      }
    `;
    expect(tintedViewNestingOffenders(broken).length).toBe(1);

    const clean = `
      function Card() {
        const outerSignal = containerFor(palette, 'warning');
        const innerSignal = containerFor(palette, 'danger');
        return (
          <View style={{ backgroundColor: outerSignal.fill }}>
            <Text>flat</Text>
          </View>
        );
      }
      function OtherCard() {
        return <View style={{ backgroundColor: innerSignal.fill }} />;
      }
    `;
    expect(tintedViewNestingOffenders(clean)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The real tree.
// ---------------------------------------------------------------------------

const SCREENS = screenFiles();

describe('LEGACY_EXEMPT lists stay honest', () => {
  const scoped = new Set(SCREENS.map((file) => file.relative));

  it.each([
    ['rhythm', RHYTHM_LEGACY_EXEMPT],
    ['overline', OVERLINE_LEGACY_EXEMPT],
    ['header', HEADER_LEGACY_EXEMPT],
    ['nesting', NESTING_LEGACY_EXEMPT],
  ] as const)('%s exemptions name a screen that still exists in scope', (_label, exempt) => {
    const stale = [...exempt].filter((relative) => !scoped.has(relative));
    expect(stale).toEqual([]);
  });
});

describe('§8 rhythm: no numeric paddingHorizontal/paddingBottom literal on a content/container key', () => {
  it.each(
    SCREENS.filter((file) => !RHYTHM_LEGACY_EXEMPT.has(file.relative)).map(
      (file) => [file.relative, file] as const
    )
  )('%s', (_relative, file) => {
    expect(rhythmLiteralOffenders(file.source)).toEqual([]);
  });
});

describe('§4: at most one overline per screen', () => {
  it.each(
    SCREENS.filter((file) => !OVERLINE_LEGACY_EXEMPT.has(file.relative)).map(
      (file) => [file.relative, file] as const
    )
  )('%s', (_relative, file) => {
    expect(overlineSiteCount(file.source)).toBeLessThanOrEqual(1);
  });
});

describe('§1: at most one ScreenIdentityHeader per screen', () => {
  it.each(
    SCREENS.filter((file) => !HEADER_LEGACY_EXEMPT.has(file.relative)).map(
      (file) => [file.relative, file] as const
    )
  )('%s', (_relative, file) => {
    expect(screenIdentityHeaderCount(file.source)).toBeLessThanOrEqual(1);
  });
});

describe('no containerFor-tinted View nested inside another (card-in-card)', () => {
  it.each(
    SCREENS.filter((file) => !NESTING_LEGACY_EXEMPT.has(file.relative)).map(
      (file) => [file.relative, file] as const
    )
  )('%s', (_relative, file) => {
    expect(tintedViewNestingOffenders(file.source)).toEqual([]);
  });
});
