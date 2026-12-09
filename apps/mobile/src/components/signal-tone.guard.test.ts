import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Guard for the composition rebuild (B3b): the six money screens migrated off
 * `SignalCard`/`SignalAction`/`StatusPill`/`SectionHeading` onto
 * `FieldScreen`/`FieldAction`/`FieldAlert`/`StatusIndicator`/`SectionHeader`/
 * `ActionRow`, and the three legacy components were deleted. This file used to
 * guard the OLD idiom (a `SignalCard tone="primary"` standing in for a button,
 * one hand-pinned amber `SignalAction`); it now guards the NEW one:
 *
 *   1. The three legacy components stay deleted.
 *   2. None of the seven money screens re-import or re-render them.
 *   3. Every money-writing primary action is a `FieldAction tone="primary"`
 *      (never a coloured card standing in for a button).
 *   4. Every Retry affordance is a `FieldAction` with no non-primary tone.
 *   5. No screen paints a soft/tinted fill directly (`*Soft` palette keys) —
 *      soft containers are `FieldAlert`/`StatusIndicator`'s job now, never a
 *      screen's own JSX, so a colour slab cannot creep back in unnoticed.
 *   6. `heroValue`-styled Text is never paired with a semantic status colour —
 *      the money law: status recolours a WORD, never the number.
 *
 * Comments are stripped before matching: a guard that reads its own prose must
 * not be satisfiable (or defeatable) by editing a comment.
 */

const SRC = path.join(path.dirname(new URL(import.meta.url).pathname), '..');

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

function read(relPath: string): string {
  return stripComments(readFileSync(path.join(SRC, relPath), 'utf8'));
}

const MONEY_SCREENS = [
  'screens/money-screen.tsx',
  'screens/office-money-screen.tsx',
  'screens/driver-earnings-screen.tsx',
  'screens/load-finance-screen.tsx',
  'screens/settlement-detail-screen.tsx',
  'screens/expenses-screen.tsx',
  'screens/cod-report-screen.tsx',
] as const;

const DELETED_COMPONENTS = [
  'components/signal-card.tsx',
  'components/section-heading.tsx',
  'components/status-pill.tsx',
] as const;

describe('the pre-rebuild vocabulary stays deleted', () => {
  it.each(DELETED_COMPONENTS)('%s no longer exists', (relPath) => {
    expect(existsSync(path.join(SRC, relPath))).toBe(false);
  });

  it.each(MONEY_SCREENS)('%s never imports or renders SignalCard/SignalAction', (relPath) => {
    const src = read(relPath);
    expect(src).not.toMatch(/\bSignalCard\b/);
    expect(src).not.toMatch(/\bSignalAction\b/);
  });

  it.each(MONEY_SCREENS)('%s never imports or renders StatusPill/SectionHeading', (relPath) => {
    const src = read(relPath);
    expect(src).not.toMatch(/\bStatusPill\b/);
    expect(src).not.toMatch(/\bSectionHeading\b/);
  });

  it.each(MONEY_SCREENS)('%s never paints a soft/tinted fill directly — that is FieldAlert/StatusIndicator\'s job', (relPath) => {
    const src = read(relPath);
    expect(src).not.toMatch(/\b(action|warning|success|danger|info)Soft\b/);
  });
});

describe('money-writing primary actions are FieldAction tone="primary"', () => {
  /** label text -> the screen that must render it as the ONE primary action. */
  const PRIMARY_CTAS = [
    ['screens/load-finance-screen.tsx', 'Record payment'],
    ['screens/expenses-screen.tsx', 'claim'], // dynamic label: "Submit $X claim" / "Submit claim"
    ['screens/cod-report-screen.tsx', 'report'], // dynamic label: "Send report" / "Replace report"
  ] as const;

  it.each(PRIMARY_CTAS)('%s renders its money-writing CTA on a FieldAction tone="primary"', (relPath, needle) => {
    const src = read(relPath);
    const fieldActions = [...src.matchAll(/<FieldAction\b([\s\S]*?)\/>/g)].map((m) => m[1]);
    const match = fieldActions.find((props) => props.includes(needle));
    expect(match, `${relPath} has no <FieldAction> mentioning "${needle}"`).toBeDefined();
    expect(match, `${relPath}'s "${needle}" FieldAction is not tone="primary"`).toMatch(/tone="primary"/);
  });
});

describe('every Retry affordance is a plain (primary) FieldAction', () => {
  it.each(MONEY_SCREENS)('%s never puts a Retry on a non-primary tone', (relPath) => {
    const src = read(relPath);
    const retries = [...src.matchAll(/<FieldAction\b([\s\S]*?)\/>/g)]
      .map((m) => m[1])
      .filter((props) => /label="Retry/.test(props));
    for (const props of retries) {
      expect(props, `${relPath}: a Retry FieldAction carries a non-primary tone`).not.toMatch(
        /tone="(?:secondary|destructive|instrument)"/
      );
    }
  });

  it('at least one screen still has a Retry affordance to guard', () => {
    const anyRetry = MONEY_SCREENS.some((relPath) => /label="Retry/.test(read(relPath)));
    expect(anyRetry).toBe(true);
  });
});

describe('money law: the hero number is never recoloured', () => {
  it.each(MONEY_SCREENS)('%s never pairs mobileTypography.heroValue with a semantic ink colour', (relPath) => {
    const src = read(relPath);
    const matches = [...src.matchAll(/mobileTypography\.heroValue/g)];
    for (const match of matches) {
      const start = Math.max(0, (match.index ?? 0) - 40);
      const end = Math.min(src.length, (match.index ?? 0) + 260);
      const snippet = src.slice(start, end);
      expect(
        snippet,
        `${relPath}: a heroValue-styled Text is near a semantic status colour — status recolours a WORD, never the number`
      ).not.toMatch(/color:\s*colors\.(warningInk|successInk|dangerInk)\b/);
    }
  });
});
