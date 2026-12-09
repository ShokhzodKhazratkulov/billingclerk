import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { TextStyle } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import { mobileTypography } from './foundation';

vi.mock('react-native', () => ({ useColorScheme: () => 'light' }));

/**
 * Guard for F4 / §18 item 18 (S6) — shipped screens forking the type scale as
 * bare literals instead of consuming `mobileTypography` (`foundation.ts`).
 *
 * Mirrors the scan scope `foundation.test.ts` uses for its (non-stripping)
 * color guard: the executable directories, plus `design/inspection`'s
 * component files by name rather than the `design/` directory — `design/`
 * itself must never be a directory entry here, because `foundation.ts` is
 * where every `mobileTypography` role's own numbers legitimately live.
 */
const MOBILE_SRC = path.join(path.dirname(new URL(import.meta.url).pathname), '..');

// A guard reads CODE, not prose: a comment merely mentioning `fontSize` must
// not be able to trip (or satisfy) this guard. Comments are removed before
// any matching happens, below.
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else if (/\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const EXECUTABLE_DIRS = ['app', 'components', 'inspection', 'providers', 'screens'];
const files = [
  ...EXECUTABLE_DIRS.flatMap((dir) => walk(path.join(MOBILE_SRC, dir))),
  ...walk(path.join(MOBILE_SRC, 'design/inspection')),
].map((absolute) => ({
  relative: path.relative(MOBILE_SRC, absolute).split(path.sep).join('/'),
  stripped: stripComments(readFileSync(absolute, 'utf8')),
}));

/**
 * Guard for Electric Blue Slice D — the canonical scale itself
 * (`mobileTypography` in `foundation.ts`), as opposed to the file-scan
 * guards below which police everything ELSE that consumes it. This is where
 * `foundation.ts` legitimately owns every role's raw numbers, so the checks
 * here run against the live, imported object rather than string source.
 *
 * The fifteen canonical roles. Anything exported from `mobileTypography`
 * that is not in this list must be a MIGRATION ALIAS — see ALIAS_TO_CANONICAL
 * below — never a sixteenth distinct style object under a new name.
 */
const CANONICAL_ROLES = [
  'display',
  'heroValue',
  'titleLarge',
  'title',
  'sectionTitle',
  'rowTitle',
  'cardTitle',
  'body',
  'bodyStrong',
  'label',
  'meta',
  'overline',
  'micro',
  'numeric',
  'microNumeric',
] as const;

/**
 * Every migration-alias name, mapped to the canonical role it must be
 * reference-equal to. Old call sites (`screenTitle`, `bigMoney`, …) render
 * byte-identical to a migrated call site only if this holds — a fresh
 * literal masquerading under an old name would silently fork the scale.
 */
const ALIAS_TO_CANONICAL: Record<string, keyof typeof mobileTypography> = {
  screenTitle: 'display',
  heroTitle: 'display',
  bigMoney: 'heroValue',
  statNumber: 'numeric',
  tinyNumber: 'microNumeric',
  gateTitle: 'titleLarge',
  heavyTitle: 'title',
  cardHeading: 'cardTitle',
  subtitleBold: 'cardTitle',
  bodyPlain: 'body',
  gateBody: 'body',
  fieldText: 'body',
  bodyEmphasis: 'bodyStrong',
  caption: 'meta',
  cardDetail: 'meta',
  detail: 'label',
  detailStrong: 'label',
  strongDetail: 'label',
  labelStrong: 'label',
  labelBold: 'label',
  labelBase: 'label',
  buttonLabelStrong: 'bodyStrong',
  instrumentLabel: 'overline',
  microLabel: 'overline',
  tinyLabel: 'overline',
  badgeText: 'micro',
  microDetail: 'micro',
  microStrong: 'micro',
  microPlain: 'micro',
};

describe('mobileTypography holds the canonical scale law', () => {
  it('exports exactly the canonical roles plus the known migration aliases — nothing else', () => {
    // Catches a brand-new role OR a brand-new alias name added directly to
    // `mobileTypography` without updating this guard.
    const expectedKeys = [...CANONICAL_ROLES, ...Object.keys(ALIAS_TO_CANONICAL)].sort();
    expect(Object.keys(mobileTypography).sort()).toEqual(expectedKeys);
  });

  it('holds exactly fifteen canonical roles — a 40th distinct style object fails this', () => {
    // Dedupe by reference: aliases point at a canonical object, so counting
    // unique references (not key count) is what actually rejects someone
    // adding a sixteenth DISTINCT style object under an existing alias name
    // instead of reusing a canonical one.
    const distinct = new Set(Object.values(mobileTypography));
    expect(distinct.size).toBe(CANONICAL_ROLES.length);
  });

  it.each(Object.entries(ALIAS_TO_CANONICAL))(
    'keeps alias %s reference-equal to its canonical role %s',
    (alias, canonical) => {
      expect(mobileTypography[alias as keyof typeof mobileTypography]).toBe(
        mobileTypography[canonical]
      );
    }
  );

  it('carries no lineHeight on any canonical role', () => {
    // Runtime check on the live values — the file-scan guard below never
    // sees `foundation.ts` itself (by design: this is where the roles'
    // numbers legitimately live), so this is the only guard that would
    // catch a lineHeight added directly to a role definition.
    const offenders = CANONICAL_ROLES.filter(
      (role) => 'lineHeight' in mobileTypography[role]
    );
    expect(offenders).toEqual([]);
  });

  it('permits textTransform: uppercase on exactly one canonical role', () => {
    const uppercaseRoles = CANONICAL_ROLES.filter(
      (role) => (mobileTypography[role] as TextStyle).textTransform === 'uppercase'
    );
    expect(uppercaseRoles).toEqual(['overline']);
  });
});

describe('no fixed lineHeight anywhere in scope', () => {
  it('never pairs a literal fontSize with a literal lineHeight', () => {
    // Rule (c), unconditional: `foundation.ts` documents why — a fixed
    // lineHeight and a scaling fontSize invert at large accessibility text
    // sizes and clip/overlap. Every site in scope was swept clean; unlike the
    // fontSize/fontWeight ban below, this one carries NO per-file allowance.
    const offenders = files.filter((file) => /lineHeight\s*:\s*[0-9]/.test(file.stripped));
    expect(offenders.map((file) => file.relative)).toEqual([]);
  });
});

/**
 * §18 item 18 governs every surface, including ones that don't exist yet — a
 * guard that only checks a hand-maintained MIGRATED_FILES set goes green on a
 * brand-new screen full of literal forks the instant it lands, because it was
 * never added to the set. So the ban below is the default for EVERY file this
 * guard scans; LEGACY_EXEMPT is the narrow, frozen carve-out, not the other
 * way around. It enumerates exactly the pre-existing, not-yet-migrated files
 * S6 measured and disclosed (its report lists each by file:line) — nothing
 * else, including anything added after this commit, may join it silently.
 * lineHeight above has no carve-out of any kind, in either direction.
 */
const LEGACY_EXEMPT = new Set([
  // `components/header-fallback-back-button.tsx` left this list in the
  // 2026-09-08 slop wave (A9): its only literal was the 17pt back LABEL, and
  // the fallback is a bare chevron now. The ratchet only tightens.
  'components/operations-command-sheet.tsx',
  'screens/design-system-gallery-screen.tsx',
]);

/**
 * A short list the CI drift check below must never be able to shrink itself
 * against: the files S6 fully migrated (or partially, leaving only the
 * documented singletons in SINGLETON_ALLOWLIST) — every one of these must be
 * ENFORCED, i.e. absent from LEGACY_EXEMPT, or the ratchet has quietly gone
 * slack on the very files this slice was written to close.
 */
const MUST_BE_ENFORCED = new Set([
  'components/header-fallback-back-button.tsx',
  'screens/today-screen.tsx',
  'screens/inspection-screen.styles.ts',
  'screens/operations-screen.tsx',
  'screens/load-finance-screen.tsx',
  'screens/operations-today-screen.tsx',
  'screens/expenses-screen.tsx',
  'screens/office-money-screen.tsx',
  'screens/cod-report-screen.tsx',
  'screens/money-screen.tsx',
  'screens/settlement-detail-screen.tsx',
  'screens/driver-earnings-screen.tsx',
]);

/**
 * Each entry is `file#styleKey` for a style object the S6 sweep measured as a
 * true singleton — no other site in the whole scope pairs the same
 * (fontSize, fontWeight, letterSpacing, textTransform) — and chose to leave
 * as a local literal rather than mint a one-occurrence token for. Narrow and
 * explicit: this is the only way an ENFORCED file may still contain a literal
 * fontSize/fontWeight below.
 */
const SINGLETON_ALLOWLIST = new Set([
  'screens/today-screen.tsx#instrumentPlace',
  // inspection-screen.styles.ts#title/stepLabel/cardTitle/percent/
  // evidenceStatus migrated to canonical roles (§F composition rebuild) —
  // `percent` itself was deleted with the giant-percentage card it drew
  // (M-28/D). Never re-add: shrink this list, never widen it.
  'screens/operations-screen.tsx#riskLabel',
  'screens/operations-today-screen.tsx#instrumentTitle',
]);

// Finds `identifier: { ... }` style-object literals via balanced-brace
// scanning (object values can themselves contain braces via nested arrays,
// so a non-greedy regex would truncate early on entries like
// `fontVariant: ['tabular-nums']`).
//
// Also finds inline JSX style-prop object literals — `style={{ ... }}`,
// `headerStyle={{ ... }}`, `contentContainerStyle={{ ... }}` and so on. A
// brand-new screen that never runs its style through `StyleSheet.create` (or
// a shared style module) has no `identifier: {` for the first pattern to
// find at all, so a literal fontSize/fontWeight forked directly into a JSX
// `style` prop passed this guard entirely until this second pattern was
// added — same balanced-brace scan, anchored on `prop={{` instead of
// `key: {` (the prop's OWN `{` opens the JSX expression container; the scan
// starts at the object literal's `{` right after it).
function styleObjects(source: string): { key: string; body: string }[] {
  const found: { key: string; body: string }[] = [];
  const patterns = [/([A-Za-z0-9_]+)\s*:\s*\{/g, /([A-Za-z0-9_]+)\s*=\s*\{\{/g];
  for (const keyPattern of patterns) {
    let match: RegExpExecArray | null;
    while ((match = keyPattern.exec(source))) {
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
  }
  return found;
}

describe('LEGACY_EXEMPT stays honest', () => {
  const scoped = new Set(files.map((file) => file.relative));

  it('every exempt entry is a file that still exists in scope', () => {
    // A renamed or deleted legacy file must be PRUNED from this list — never
    // left in it. Left in, a stale entry is inert (it just never matches
    // anything); the danger is the opposite direction, so this only checks
    // for entries that no longer resolve, and does not attempt to guess
    // whether a rename should carry the exemption forward. It should not:
    // the new path is a fresh file as far as this guard is concerned, and
    // gets the zero-literal bar by default like any other new file.
    const stale = [...LEGACY_EXEMPT].filter((relative) => !scoped.has(relative));
    expect(stale).toEqual([]);
  });

  it('never re-admits a file this slice migrated', () => {
    const reAdmitted = [...MUST_BE_ENFORCED].filter((relative) => LEGACY_EXEMPT.has(relative));
    expect(reAdmitted).toEqual([]);
  });
});

describe('no literal fontSize/fontWeight fork of the type scale, anywhere not legacy-exempt', () => {
  // Default-enforced: every file this guard scans, MINUS the frozen
  // LEGACY_EXEMPT carve-out. A brand-new screen is enforced the moment it
  // exists, with zero action required to add it to any list.
  const enforced = files.filter((file) => !LEGACY_EXEMPT.has(file.relative));

  it('enforces at least the files this slice migrated', () => {
    const enforcedPaths = new Set(enforced.map((file) => file.relative));
    const missing = [...MUST_BE_ENFORCED].filter((relative) => !enforcedPaths.has(relative));
    expect(missing).toEqual([]);
  });

  it.each(enforced.map((file) => [file.relative, file] as const))(
    'holds %s to the mobileTypography scale',
    (relative, file) => {
      const violations = styleObjects(file.stripped)
        .filter((object) => /fontSize\s*:\s*[0-9]|fontWeight\s*:\s*(['"]|[0-9])/.test(object.body))
        .filter((object) => !SINGLETON_ALLOWLIST.has(`${relative}#${object.key}`))
        .map((object) => object.key);
      expect(violations).toEqual([]);
    }
  );
});
