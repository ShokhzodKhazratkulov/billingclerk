import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Source guards for the Stop Closeout SCREEN.
 *
 * Everything this screen DECIDES is asserted for real in
 * `stop-closeout-model.test.ts`. What follows pins the properties whose
 * violation is silent: a composite on the wire, an unresolved COD query read as
 * a filed report, and the whole-dollar money formatter.
 *
 * `apps/mobile` has no React renderer — `vitest.config.ts` is
 * `environment: 'node'` and collects `*.test.ts` only — so these are text
 * guards, and they say so.
 */
const HERE = path.dirname(new URL(import.meta.url).pathname);
const SCREEN = readFileSync(path.join(HERE, 'stop-closeout-screen.tsx'), 'utf8');
const MODEL = readFileSync(
  path.join(HERE, '..', 'inspection', 'stop-closeout-model.ts'),
  'utf8'
);

describe('the wire', () => {
  it('sends the legacy confirm through the one mapping that owns it', () => {
    // `workflow-server.ts` validates `z.enum(DRIVER_WORKFLOW_COMMANDS)` and no
    // composite executor exists in `src/`. A 400 classifies as `blocked` with
    // `nextAttemptAt: null` — terminal for the life of the install.
    expect(SCREEN).toMatch(/stopConfirmCommand\(phase\)/);
    expect(SCREEN).not.toMatch(/complete-pickup|complete-delivery/);
    expect(SCREEN).not.toMatch(/confirm-pickup-inspection|confirm-delivery-inspection/);
  });

  it('sends that confirm ONLY when nothing local can carry the stop', () => {
    // With a local session, the confirm is already queued and
    // `assertStopCloseout` releases it. Sending a second one in the foreground
    // would race the outbox for the same transition — C-34's exact shape.
    const call = SCREEN.slice(SCREEN.indexOf('const completeStop'));
    const guarded = call.slice(0, call.indexOf('} catch (cause)'));
    expect(guarded).toMatch(/if \(model\.action\.requiresConnectivity\)/);
    expect(guarded.indexOf('assertStopCloseout')).toBeLessThan(
      guarded.indexOf('executeWorkflow')
    );
  });
});

describe('the COD gate', () => {
  it('treats an unresolved query as unknown, never as owed', () => {
    // A phone out of coverage cannot know whether the report was filed.
    // Collapsing that into `owed` disables the driver's one action on every
    // stop with no signal, on loads with no COD problem at all.
    expect(SCREEN).toMatch(/codQuery\.data[\s\S]{0,120}'unknown'/);
    expect(MODEL).toMatch(/blocking:\s*gate === 'owed'/);
  });

  it('asks the server only on a COD load', () => {
    expect(SCREEN).toMatch(/enabled:\s*!isDemo\s*&&\s*Boolean\(load\?\.isCod\)/);
  });

  it('never fires in demo (M-41) — the one demo screen that used to hit a live network call', () => {
    // `authenticationKey` is the literal string 'demo' in demo mode, which is
    // truthy — `authenticationKey !== null` alone does not gate this out.
    // `isDemo` is the only thing that does.
    const enabledExpr = SCREEN.slice(
      SCREEN.indexOf('const codQuery'),
      SCREEN.indexOf('queryKey: codPromptQueryKey')
    );
    expect(enabledExpr).toMatch(/!isDemo\s*&&/);
  });
});

describe('money', () => {
  it('uses the exact formatter, in the model, and never the whole-dollar one', () => {
    // `formatMoney` sets `maximumFractionDigits: 0`; $1,249.99 prints as
    // $1,250 on a screen that states what the driver collected (C-5,
    // D-2026-0729-3).
    expect(MODEL).toMatch(/formatMoneyExact\(/);
    expect(MODEL).not.toMatch(/\bformatMoney\(/);
    expect(SCREEN).not.toMatch(/formatMoney/);
  });
});

describe('the screen decides nothing', () => {
  it('reads its lines, rows, gate and notes off the model', () => {
    expect(SCREEN).toMatch(/stopCloseoutModel\(\{/);
    expect(SCREEN).toMatch(/model\.accountabilityLine/);
    expect(SCREEN).toMatch(/model\.rows\.map\(/);
    expect(SCREEN).toMatch(/model\.action\.enabled/);
  });

  it('never re-derives who is accounted for', () => {
    expect(SCREEN).not.toMatch(/isVehicleSigned|vehiclesAwaitingInspection/);
    expect(SCREEN).not.toMatch(/confirmed\s*\+\s*locallyAccounted/);
  });
});

describe('one sentence, one date, one banner (D1-1, D1-2, D1-7)', () => {
  // Comments stripped: a guard must read code, and this file's own prose
  // names every string it forbids.
  const CODE = SCREEN.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

  it('narrates the sync state exactly once', () => {
    // FOUR components said it on this one screen: the progress strip, two
    // summary-card lines, and an info banner. One line, from the composer
    // the sibling stop screen shares.
    expect(CODE).not.toMatch(/VehicleProgressStrip/);
    expect(CODE).not.toMatch(/summaryLines/);
    expect(CODE.match(/model\.accountabilityLine/g)).toHaveLength(1);
  });

  it('never draws the date as a badge (spec §4: no blue date dot)', () => {
    expect(CODE).not.toMatch(/badgeLabel=\{identity\.dayLabel\}/);
    expect(CODE).not.toMatch(/badgeTone="action"/);
    // It is meta text instead, through the composer both stop screens share.
    expect(CODE).toMatch(/subtitle=\{stopIdentityMeta\(identity\)\}/);
  });

  it('never titles a banner with the screen\'s own name', () => {
    // "This stop", on the stop screen, above the sentence that says the
    // actual thing. The message IS the title now.
    expect(CODE).not.toMatch(/title="This stop"/);
  });

  it('does not restate the accountability line inside a refusal box', () => {
    // The 'waiting' refusal's headline is "Signed on this device, not sent
    // yet" — the accountability line, boxed, a fourth time. A refusal the
    // driver must ACT on still gets its banner, and Try again survives both.
    expect(CODE).toMatch(/refusal\.audience === 'waiting' \? null/);
    expect(CODE).toMatch(/model\.refusal\.retryable/);
  });

  it('renders the primary\'s caption (D1-6)', () => {
    // The one thing that makes an enabled primary honest under "0 of 1
    // confirmed by the office".
    expect(CODE).toMatch(/model\.action\.caption/);
  });
});

describe('the model stays free of the store and the server', () => {
  it('imports neither', () => {
    // C-8, and the reason the node tests need no native mocks (C-35).
    expect(MODEL).not.toMatch(/@\/inspection\/(store|repository)/);
    expect(MODEL).not.toMatch(/expo-sqlite|expo-file-system/);
  });
});

describe('the primary is a real button, not decoration (regression lock, no instance filed)', () => {
  // Comments stripped first — a guard must read code, not the prose
  // explaining it (see this file's own §"one sentence, one date, one
  // banner"). An idb `describe-all` on the live screen found NO button in
  // the accessibility tree for "Complete pickup" / "Complete delivery"; a
  // primitive drawn without a role-bearing wrapper is invisible to VoiceOver
  // and to any assistive tech walking the AX tree, whatever it looks like on
  // screen.
  const CODE = SCREEN.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const COMPONENTS = readFileSync(
    path.join(HERE, '..', 'design', 'mobile-components.tsx'),
    'utf8'
  ).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

  it('draws "Complete pickup" / "Complete delivery" through FieldAction, never a bare Pressable', () => {
    const primary = CODE.match(/<FieldAction\b[^>]*?label=\{model\.action\.label\}[\s\S]*?\/>/);
    expect(primary).not.toBeNull();
    expect(primary?.[0]).toMatch(/label=\{model\.action\.label\}/);
  });

  it('FieldAction — the shared primitive every screen primary owes its role to — carries accessibilityRole="button"', () => {
    const start = COMPONENTS.indexOf('export function FieldAction');
    expect(start).toBeGreaterThan(-1);
    const end = COMPONENTS.indexOf('export function SectionHeader');
    const body = COMPONENTS.slice(start, end > start ? end : undefined);
    expect(body).toMatch(/accessibilityRole="button"/);
  });
});
