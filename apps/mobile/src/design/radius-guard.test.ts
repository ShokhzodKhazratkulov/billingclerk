import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { mobileRadius } from './foundation';

vi.mock('react-native', () => ({ useColorScheme: () => 'light' }));

/**
 * Guard for the radius diet (Phase 2 de-slop, S0, owner-locked 2026-08-18):
 * exactly THREE radii exist app-wide — `card` (20), `control` (14, per the
 * owner's pixel note: the written spec once said "input 12", but `control`
 * shipped at 14 and every layout/contrast gate was tuned against that value,
 * so 14 stands pending a design-panel review), and `pill` (999). The former
 * `compact` (10), `alert` (=control) and `instrument` (=card) members were
 * aliases/near-duplicates, all migrated to `control`/`card` at their call
 * sites, then deleted from `mobileRadius` itself.
 *
 * A guard reads CODE, not prose: a comment merely mentioning `borderRadius`
 * must not be able to trip (or satisfy) this guard. Comments are stripped
 * before any matching happens, below.
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

const MOBILE_SRC = path.join(path.dirname(new URL(import.meta.url).pathname), '..');

/**
 * Scope: every hand-authored `.ts`/`.tsx` file under `apps/mobile/src`,
 * EXCLUDING test files (which assert on literals, not consume the scale),
 * `design/generated/**` (auto-generated brand-token source, never hand
 * edited), and `design/foundation.ts` itself — the one file where
 * `mobileRadius`'s own three raw numbers legitimately live.
 */
function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (full.split(path.sep).join('/').endsWith('design/generated')) continue;
      walk(full, out);
    } else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const files = walk(MOBILE_SRC)
  .map((absolute) => ({
    relative: path.relative(MOBILE_SRC, absolute).split(path.sep).join('/'),
    stripped: stripComments(readFileSync(absolute, 'utf8')),
  }))
  .filter((file) => file.relative !== 'design/foundation.ts');

// Finds `identifier: { ... }` style-object literals via balanced-brace
// scanning (object values can themselves contain braces via nested arrays,
// so a non-greedy regex would truncate early on an entry like
// `fontVariant: ['tabular-nums']`), plus inline JSX style-prop object
// literals (`style={{ ... }}`). Mirrors `typography-guard.test.ts`'s scan.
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

describe('mobileRadius holds the three-member radius law', () => {
  it('exports exactly card, control and pill — nothing else', () => {
    expect(Object.keys(mobileRadius).sort()).toEqual(['card', 'control', 'pill']);
  });

  it('pins the three canonical values', () => {
    expect(mobileRadius).toEqual({ control: 14, card: 20, pill: 999 });
  });
});

/**
 * The radius diet's own ratchet: every literal `borderRadius: <number>` this
 * S0 sweep measured and could not migrate mechanically-safely (a tiny 2-4px
 * signal/tick bar whose rounding is incidental clamping, not a design
 * decision, or a text label whose fixed height doesn't exist at the style
 * level) — nothing else. Keyed `file#styleKey` (not just file) so a NEW
 * literal added anywhere else in an already-exempt file still fails this
 * guard; only shrinks going forward, never grows.
 */
const LEGACY_EXEMPT = new Set([
  'maps/load-route-map.tsx#pinLabel',
  'design/mobile-components.tsx#instrumentSignal',
  'screens/guided-inspection-camera-screen.styles.ts#zoomLevel',
]);

describe('LEGACY_EXEMPT stays honest', () => {
  it('every exempt entry is a file that still exists in scope', () => {
    const scopedFiles = new Set(files.map((file) => file.relative));
    const stale = [...LEGACY_EXEMPT].filter(
      (entry) => !scopedFiles.has(entry.split('#')[0])
    );
    expect(stale).toEqual([]);
  });
});

describe('no literal borderRadius outside the three mobileRadius tokens, anywhere not legacy-exempt', () => {
  it.each(files.map((file) => [file.relative, file] as const))(
    'holds %s to card/control/pill — no bare borderRadius number',
    (relative, file) => {
      const violations = styleObjects(file.stripped)
        .filter((object) => /borderRadius\s*:\s*[0-9]/.test(object.body))
        .filter((object) => !LEGACY_EXEMPT.has(`${relative}#${object.key}`))
        .map((object) => object.key);
      expect(violations).toEqual([]);
    }
  );
});

/**
 * Slop wave A6 — the segmented filter chips (Dispatch/Work) and the form's
 * choice chips are `control`, never `pill` (spec §9: chips sit at the same
 * radius as the search input directly above them).
 *
 * MEASURED before writing: both were ALREADY `mobileRadius.control` on the
 * tree, and the "pill chips" reading of `driver__work__light.png` does not
 * reproduce — the corner profile of the selected "All" chip in
 * `owner__dispatch-all-filter__light.png` is a ~14pt continuous curve on a
 * ~33pt-tall chip, not a semicircle. So this is a PIN, not a fix: the shape
 * is correct today and this is what stops it drifting to `pill` later.
 */
const CHIP_STYLES = [
  { file: 'screens/operations-queue-header.tsx', key: 'filter' },
  { file: 'design/form-components.tsx', key: 'chip' },
];

describe('segmented chips stay at control radius', () => {
  it.each(CHIP_STYLES.map((chip) => [`${chip.file}#${chip.key}`, chip] as const))(
    '%s uses mobileRadius.control',
    (entry, chip) => {
      const source = files.find((file) => file.relative === chip.file);
      expect(source, `${chip.file} is not in scope`).toBeDefined();
      const object = styleObjects(source!.stripped).find(
        (candidate) => candidate.key === chip.key
      );
      expect(object, `${entry} no longer exists — update this guard`).toBeDefined();
      expect(object!.body).toMatch(/borderRadius:\s*mobileRadius\.control/);
      expect(object!.body).not.toMatch(/borderRadius:\s*mobileRadius\.pill/);
    }
  );
});
