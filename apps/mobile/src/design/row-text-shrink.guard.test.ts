import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Slop wave A2/A3/A8 — how a shared primitive's TEXT behaves in a row.
 *
 * Three classes of the same defect, all found on the same screenshots:
 *  - a secondary label sharing a row with a title, laid out at its intrinsic
 *    width because it never declared `flexShrink: 1`, so it ran off the
 *    screen edge and was clipped mid-word (`SectionHeader`'s detail);
 *  - an instruction clamped so low that the MIDDLE of it disappeared
 *    (`ActionRow`'s detail at two lines);
 *  - a status label shouting in an ad-hoc uppercase micro-role instead of
 *    `overline`, the only role `foundation.ts` licenses to do that.
 *
 * These are properties of the design system's own style objects, so the guard
 * asserts the property (C-62) rather than re-listing today's call sites.
 * Comments are stripped first: a guard that can match its own explanation
 * protects nothing.
 */

const DESIGN_DIR = path.dirname(new URL(import.meta.url).pathname);

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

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

/** Every hand-authored component file in `src/design` (not its tests). */
const designFiles = readdirSync(DESIGN_DIR)
  .filter((entry) => /\.tsx$/.test(entry) && !/\.test\.tsx$/.test(entry))
  .sort()
  .map((entry) => ({
    relative: entry,
    stripped: stripComments(readFileSync(path.join(DESIGN_DIR, entry), 'utf8')),
  }));

/**
 * The secondary Text style in each row-layout primitive, `file#styleKey`.
 * Each one shares a horizontal row with a title/value that takes priority,
 * so each one must be the thing that gives. Adding a row primitive means
 * adding its secondary here — the list only grows with the system.
 */
const ROW_SECONDARY_TEXT = [
  'mobile-components.tsx#sectionMeta',
  'mobile-components.tsx#statusText',
  'mobile-components.tsx#identitySubtitle',
  'action-row.tsx#detail',
  'operational-components.tsx#meta',
];

describe('row-layout secondary text can always give way', () => {
  it.each(ROW_SECONDARY_TEXT)('%s declares flexShrink: 1', (entry) => {
    const [file, key] = entry.split('#');
    const source = designFiles.find((candidate) => candidate.relative === file);
    expect(source, `${file} is not in src/design`).toBeDefined();
    const object = styleObjects(source!.stripped).find(
      (candidate) => candidate.key === key
    );
    expect(object, `${entry} no longer exists — update this guard`).toBeDefined();
    expect(object!.body).toMatch(/flexShrink:\s*1/);
  });
});

describe('uppercase belongs to the overline role alone', () => {
  /**
   * MEASURED carve-out, may only shrink: the inspection chassis still carries
   * one ad-hoc uppercase micro-label. `design/inspection/**` is owned by the
   * inspection sweep, not by this package.
   */
  const UPPERCASE_ALLOWLIST = new Set(['inspection/inspection-components.tsx']);

  const scanned = [
    ...designFiles,
    ...readdirSync(path.join(DESIGN_DIR, 'inspection'))
      .filter((entry) => /\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry))
      .map((entry) => ({
        relative: `inspection/${entry}`,
        stripped: stripComments(
          readFileSync(path.join(DESIGN_DIR, 'inspection', entry), 'utf8')
        ),
      })),
  ];

  it('no design primitive declares its own textTransform: uppercase', () => {
    const offenders = scanned
      .filter((file) => /textTransform:\s*'uppercase'/.test(file.stripped))
      .map((file) => file.relative)
      .filter((relative) => !UPPERCASE_ALLOWLIST.has(relative));
    expect(offenders).toEqual([]);
  });

  it('keeps the carve-out honest — prune an entry once it stops offending', () => {
    const byPath = new Map(scanned.map((file) => [file.relative, file]));
    const stale = [...UPPERCASE_ALLOWLIST].filter((relative) => {
      const file = byPath.get(relative);
      return !file || !/textTransform:\s*'uppercase'/.test(file.stripped);
    });
    expect(stale).toEqual([]);
  });
});

describe('ActionRow never clamps its detail below three lines', () => {
  const actionRow = designFiles.find((file) => file.relative === 'action-row.tsx')!;

  it('resolves numberOfLines from a floor of 3, never a literal 1 or 2', () => {
    const clamps = [...actionRow.stripped.matchAll(/numberOfLines=\{([^}]+)\}/g)].map(
      (match) => match[1].trim()
    );
    expect(clamps.length).toBeGreaterThan(0);
    const tooTight = clamps.filter((value) => /^[12]$/.test(value));
    expect(tooTight).toEqual([]);
    expect(actionRow.stripped).toMatch(/DETAIL_MINIMUM_LINES\s*=\s*3/);
  });
});
