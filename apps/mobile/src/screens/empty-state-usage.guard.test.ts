import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * B1-1 (slop-fix wave): three screens each grew their own lone-`<Text>`
 * empty state — `money-screen.tsx`'s "no finance access" card,
 * `office-money-screen.tsx`'s demo state ("Demo has no ledger."), and
 * `team-screen.tsx`'s centred "No drivers yet." All three now use the one
 * shared `EmptyState` primitive. Source-scan guard, comments stripped first
 * (a guard that matches its own explaining comment protects nothing) — same
 * idiom as `composition-rhythm.guard.test.ts`.
 */
const HERE = path.dirname(new URL(import.meta.url).pathname);

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

function read(relative: string): string {
  return stripComments(readFileSync(path.join(HERE, relative), 'utf8'));
}

const SCREENS = [
  'money-screen.tsx',
  'office-money-screen.tsx',
  'team-screen.tsx',
] as const;

describe('the three office empty states share one primitive', () => {
  it.each(SCREENS)('%s imports EmptyState from the shared module', (relative) => {
    expect(read(relative)).toMatch(/from '@\/design\/empty-state'/);
    expect(read(relative)).toMatch(/<EmptyState\b/);
  });

  it.each(SCREENS)('%s never renders a role identity badge on its header', (relative) => {
    // Spec §1: the header's trailing badge is a STATUS, never a filled pill
    // naming the viewer's role.
    expect(read(relative)).not.toMatch(/badgeLabel=/);
  });

  it('office-money-screen.tsx never spells the word "Demo" in user-facing copy', () => {
    // The exact defect this item fixed: "Demo has no ledger." as a lone
    // muted Text. A workspace's demo-ness is an implementation detail, never
    // something the office reads on screen.
    const source = read('office-money-screen.tsx');
    const jsxTextNodes = source.match(/>[^<>{}]*Demo[^<>{}]*</gi) ?? [];
    expect(jsxTextNodes).toEqual([]);
  });

  it('team-screen.tsx keeps the driver count in the header meta line, not a duplicated empty-state title', () => {
    const source = read('team-screen.tsx');
    expect(source).toMatch(/subtitle=\{drivers\.length/);
    expect(source).toMatch(/title="No drivers yet"/);
  });
});
