import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { pendingPtiSubmission, ptiTodayRowPlan } from './pti-today-row';

/**
 * The row that lied (real-server walk, 2026-09-09). With a signed submission
 * still in the outbox the Today row read "Pre-trip inspection · Review last
 * report · 19 checks · about 2 min · Due now" — server truth, which still said
 * the inspection was not done — while its tap read the device and (correctly)
 * opened the pending "Inspection logged" screen. Two sources, one row.
 */

describe('pendingPtiSubmission — is this phone still holding a signed DVIR?', () => {
  it('nothing pending before the driver signs and queues', () => {
    expect(
      pendingPtiSubmission({ completedAt: null, retiredAt: null, submitStatus: null })
    ).toBeNull();
  });

  it('sending while the outbox is working on it', () => {
    for (const submitStatus of ['queued', 'syncing', 'retryable', null]) {
      expect(
        pendingPtiSubmission({
          completedAt: '2026-09-09T11:20:00.000Z',
          retiredAt: null,
          submitStatus,
        }),
        String(submitStatus)
      ).toBe('sending');
    }
  });

  it('not-sent once the server has refused it', () => {
    expect(
      pendingPtiSubmission({
        completedAt: '2026-09-09T11:20:00.000Z',
        retiredAt: null,
        submitStatus: 'blocked',
      })
    ).toBe('not-sent');
  });

  it('nothing pending once the draft has SETTLED — retirement is the release', () => {
    // Acknowledged, or refused in a way that can never be accepted. Either way
    // the driver is free to start the next inspection and the row must say so.
    expect(
      pendingPtiSubmission({
        completedAt: '2026-09-09T11:20:00.000Z',
        retiredAt: '2026-09-09T11:21:00.000Z',
        submitStatus: 'done',
      })
    ).toBeNull();
    expect(
      pendingPtiSubmission({
        completedAt: '2026-09-09T11:20:00.000Z',
        retiredAt: '2026-09-09T11:21:00.000Z',
        submitStatus: 'blocked',
      })
    ).toBeNull();
  });
});

describe('ptiTodayRowPlan — pending work outranks everything else', () => {
  const CHECKS = '19 checks · about 2 min';

  it('a sending submission says so, and goes to the screen that shows it', () => {
    expect(
      ptiTodayRowPlan({
        pendingSubmission: 'sending',
        reviewRequired: true,
        dueNow: true,
        checkLabel: CHECKS,
      })
    ).toEqual({ detail: 'Sending', exceptionWord: null, destination: 'success' });
  });

  it('never says "Due now" or "Review last report" about work already signed', () => {
    // The exact defect: the gate copy and the amber word both survived a
    // submission the driver had already made.
    const plan = ptiTodayRowPlan({
      pendingSubmission: 'sending',
      reviewRequired: true,
      dueNow: true,
      checkLabel: CHECKS,
    });
    expect(plan.detail).not.toContain('Review last report');
    expect(plan.detail).not.toContain('checks');
    expect(plan.exceptionWord).toBeNull();
  });

  it('a refused submission earns the one amber word and the same destination', () => {
    expect(
      ptiTodayRowPlan({
        pendingSubmission: 'not-sent',
        reviewRequired: false,
        dueNow: true,
        checkLabel: CHECKS,
      })
    ).toEqual({
      detail: 'Saved on this phone',
      exceptionWord: 'Not sent yet',
      destination: 'success',
    });
  });

  it('the 396.13 gate copy appears ONLY when nothing is pending', () => {
    expect(
      ptiTodayRowPlan({
        pendingSubmission: null,
        reviewRequired: true,
        dueNow: true,
        checkLabel: CHECKS,
      })
    ).toEqual({
      detail: `Review last report · ${CHECKS}`,
      exceptionWord: 'Due now',
      destination: 'gate',
    });
  });

  it('an ordinary start routes to the walk and quotes the template count', () => {
    expect(
      ptiTodayRowPlan({
        pendingSubmission: null,
        reviewRequired: false,
        dueNow: true,
        checkLabel: CHECKS,
      })
    ).toEqual({ detail: CHECKS, exceptionWord: 'Due now', destination: 'walk' });
  });

  it('the post-trip row carries no amber word — it is not due, it is next', () => {
    expect(
      ptiTodayRowPlan({
        pendingSubmission: null,
        reviewRequired: false,
        dueNow: false,
        checkLabel: CHECKS,
      }).exceptionWord
    ).toBeNull();
  });
});

/**
 * `pti-today-card.tsx` is a `.tsx` this `environment: 'node'` suite never
 * collects, so the WIRING is asserted as source (the idiom
 * `composition-rhythm.guard.test.ts` uses). Comments are stripped first.
 */
describe('the card actually defers to the plan', () => {
  const CARD = readFileSync(
    path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'screens', 'pti-today-card.tsx'),
    'utf8'
  )
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

  it('builds the row from ptiTodayRowPlan, not from inline conditionals', () => {
    expect(CARD).toMatch(/ptiTodayRowPlan\(\{/);
    expect(CARD).toMatch(/detail=\{plan\.detail\}/);
    expect(CARD).toMatch(/exceptionWord=\{plan\.exceptionWord\}/);
  });

  it('feeds it the DEVICE\'s pending state, keyed by the type the row is about', () => {
    expect(CARD).toMatch(/pendingSubmission: localDraftTypes\.pending\[nextType\] \?\? null/);
  });

  it('routes to the success screen when the plan says the work is already sent', () => {
    expect(CARD).toMatch(/plan\.destination === 'success'[\s\S]{0,80}ptiSuccessRoute\(nextType\)/);
  });

  it('no longer hardcodes the gate copy or the amber word on the row', () => {
    expect(CARD).not.toMatch(/detail=\{gated \?/);
    expect(CARD).not.toMatch(/exceptionWord=\{nextType === 'PreTrip' \? 'Due now'/);
  });
});
