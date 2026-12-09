/**
 * The pure half of "a refused VIN is not a sync failure".
 *
 * Two questions live here and they are separable on purpose: which refusals
 * mean the driver typed the wrong thing (`isDriverInputRefusal`), and what the
 * stop workspace says about one that has been retired (`vinRefusalNotice`).
 *
 * The last describe is a SOURCE GUARD over the server, because the set of VIN
 * refusals is the only thing that changes the answer: a reason this build does
 * not name keeps the old behaviour, which for a `validate-vin` 422 is a
 * permanent block on everything behind it. It reads the route and the server
 * module themselves, comments stripped, so it cannot be satisfied by prose.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { vinRefusalSentence } from '@/domain/refusal';
import type { DriverIntent } from './driver-outbox-types';
import { CLEARING_REFUSAL_REASONS } from '@/inspection/sync-contract';
import {
  DELIBERATELY_TERMINAL_VIN_REFUSALS,
  DRIVER_INPUT_REFUSAL_REASONS,
  DRIVER_INPUT_REFUSAL_STATUS,
  isDriverInputRefusal,
  isStrandedInputRefusal,
  retiredVinRefusal,
  vinRefusalNotice,
} from './driver-input-refusal';

let sequence = 0;

function vinIntent(overrides: Partial<DriverIntent> = {}): DriverIntent {
  sequence += 1;
  return {
    id: `vin-${sequence}`,
    dedupeKey: 'load-1:workflow:validate-vin',
    loadId: 'load-1',
    kind: 'workflow',
    payload: {
      kind: 'workflow',
      value: {
        command: 'validate-vin',
        vin: '1HGCM82633A004352',
        vehicleId: 'vehicle-1',
        captureLocation: false,
        location: null,
      },
    },
    requestId: `ios-workflow-${sequence}`,
    status: 'queued',
    attempts: 1,
    nextAttemptAt: null,
    errorCode: null,
    error: null,
    reason: null,
    detail: null,
    refusalAttempts: 0,
    blockedAuthenticationKey: null,
    blockedUserId: null,
    supersededAt: null,
    createdAt: `2026-09-09T21:41:${String(30 + sequence).padStart(2, '0')}.000Z`,
    updatedAt: '2026-09-09T21:41:39.000Z',
    completedAt: null,
    ...overrides,
  };
}

function retired(reason: string, createdAt: string): DriverIntent {
  return vinIntent({
    status: 'blocked',
    errorCode: 'http_422',
    reason,
    error: 'The scanned VIN does not match the assigned vehicle.',
    supersededAt: '2026-09-09T21:41:40.000Z',
    createdAt,
  });
}

describe('isDriverInputRefusal', () => {
  it('names the two 422s the route answers for a VIN', () => {
    for (const reason of ['vin_mismatch', 'vin_missing']) {
      expect(
        isDriverInputRefusal({ command: 'validate-vin', status: 422, reason })
      ).toBe(true);
    }
  });

  it('names the 409 the route answers for a withdrawn vehicle', () => {
    // The rule is the REASON, not the status. Keyed on 422 alone, this refusal
    // kept the permanent block the rest of this module removes: the same dead
    // end, one status code sideways (D-2026-0909-8).
    expect(
      isDriverInputRefusal({
        command: 'validate-vin',
        status: 409,
        reason: 'vehicle_selection_required',
      })
    ).toBe(true);
  });

  it('refuses an invalid_state, which is about the load and not what was typed', () => {
    expect(
      isDriverInputRefusal({
        command: 'validate-vin',
        status: 409,
        reason: 'invalid_state',
      })
    ).toBe(false);
  });

  it('refuses a named reason that arrived on a status it never arrives on', () => {
    // A `vin_mismatch` on a 500 is a server or a proxy this build cannot
    // place, and retiring on it would throw away a command the retry curve
    // would have carried.
    expect(
      isDriverInputRefusal({
        command: 'validate-vin',
        status: 500,
        reason: 'vin_mismatch',
      })
    ).toBe(false);
    expect(
      isDriverInputRefusal({
        command: 'validate-vin',
        status: 422,
        reason: 'vehicle_selection_required',
      })
    ).toBe(false);
  });

  it('reads a stranded row through the errorCode the old build wrote', () => {
    expect(
      isStrandedInputRefusal({
        command: 'validate-vin',
        errorCode: 'http_409',
        reason: 'vehicle_selection_required',
      })
    ).toBe(true);
    expect(
      isStrandedInputRefusal({
        command: 'validate-vin',
        errorCode: 'authentication_required',
        reason: 'vin_mismatch',
      })
    ).toBe(false);
  });

  it('refuses the same reason under a different command', () => {
    // A `vin_mismatch` arriving under `complete` is a server this build does
    // not understand, and retiring a completion on a reason we cannot place is
    // strictly worse than leaving it blocked.
    expect(
      isDriverInputRefusal({ command: 'complete', status: 422, reason: 'vin_mismatch' })
    ).toBe(false);
  });

  it('refuses a 422 that names no reason', () => {
    expect(
      isDriverInputRefusal({ command: 'validate-vin', status: 422, reason: null })
    ).toBe(false);
  });
});

describe('retiredVinRefusal', () => {
  it('speaks only when every generation of the VIN has been retired', () => {
    expect(
      retiredVinRefusal([retired('vin_mismatch', '2026-09-09T21:41:31.000Z')])?.reason
    ).toBe('vin_mismatch');
  });

  it('says nothing while a corrected VIN is live', () => {
    // The driver has retyped. The refusal is answered; the notice must clear on
    // the WRITE, not when the corrected VIN lands.
    const intents = [
      retired('vin_mismatch', '2026-09-09T21:41:31.000Z'),
      vinIntent({ createdAt: '2026-09-09T21:42:00.000Z' }),
    ];
    expect(retiredVinRefusal(intents)).toBeNull();
  });

  it('says nothing once the VIN has landed', () => {
    const intents = [
      retired('vin_mismatch', '2026-09-09T21:41:31.000Z'),
      vinIntent({ status: 'done', createdAt: '2026-09-09T21:42:00.000Z' }),
    ];
    expect(retiredVinRefusal(intents)).toBeNull();
  });

  it('reports the NEWEST retired generation, not the first', () => {
    const intents = [
      retired('vin_mismatch', '2026-09-09T21:41:31.000Z'),
      retired('vin_missing', '2026-09-09T21:43:00.000Z'),
    ];
    expect(retiredVinRefusal(intents)?.reason).toBe('vin_missing');
  });

  it('says nothing about a refusal that has NOT been retired', () => {
    // The state an older build left on the phone: blocked, named, and still
    // live. The notice belongs to the retirement, not to the refusal — saying
    // it here would tell the driver to retype while the chain barrier still
    // held every later command behind the row they cannot clear.
    const stranded = vinIntent({
      status: 'blocked',
      errorCode: 'http_422',
      reason: 'vin_mismatch',
      error: 'The scanned VIN does not match the assigned vehicle.',
      supersededAt: null,
    });
    expect(retiredVinRefusal([stranded])).toBeNull();
  });

  it('ignores a retired row whose reason is not about the input', () => {
    expect(retiredVinRefusal([retired('assignment_changed', '2026-09-09T21:41:31.000Z')]))
      .toBeNull();
  });

  it('ignores other commands entirely', () => {
    const other = vinIntent({
      status: 'blocked',
      reason: 'vin_mismatch',
      supersededAt: '2026-09-09T21:41:40.000Z',
      payload: {
        kind: 'workflow',
        value: {
          command: 'complete',
          vin: null,
          vehicleId: null,
          captureLocation: false,
          location: null,
        },
      },
    });
    expect(retiredVinRefusal([other])).toBeNull();
  });
});

describe('what the driver reads', () => {
  it('names the assigned vehicle by its last six and says what to do', () => {
    expect(
      vinRefusalNotice(
        [retired('vin_mismatch', '2026-09-09T21:41:31.000Z')],
        [{ id: 'vehicle-1', vinLast6: '000001' }],
        null
      )
    ).toBe(
      'That VIN does not match the assigned vehicle (ending 000001). Read the VIN off the dash or door jamb and try again.'
    );
  });

  it('names the car the refused command named, not the other one on the load', () => {
    expect(
      vinRefusalNotice(
        [retired('vin_mismatch', '2026-09-09T21:41:31.000Z')],
        [
          { id: 'vehicle-2', vinLast6: 'AAAAAA' },
          { id: 'vehicle-1', vinLast6: '000001' },
        ],
        'ZZZZZZ'
      )
    ).toContain('ending 000001');
  });

  it('omits the fragment rather than printing an empty bracket', () => {
    expect(
      vinRefusalNotice([retired('vin_mismatch', '2026-09-09T21:41:31.000Z')], [], null)
    ).toBe(
      'That VIN does not match the assigned vehicle. Read the VIN off the dash or door jamb and try again.'
    );
  });

  it('clamps a full VIN handed to it in the last-six slot', () => {
    // The parent maps to `vinLast6`, but a caller passing a whole VIN must not
    // be able to print the answer on the screen the driver types into.
    expect(vinRefusalSentence('vin_mismatch', 'TESTDELETE0000001')).toBe(
      'That VIN does not match the assigned vehicle (ending 000001). Read the VIN off the dash or door jamb and try again.'
    );
  });

  it('never sends the driver to the licence plate for a VIN', () => {
    // "Check the plate" reads as the licence plate in a yard, which is not
    // what was typed and not where the VIN is stamped.
    expect(
      vinRefusalNotice(
        [retired('vin_mismatch', '2026-09-09T21:41:31.000Z')],
        [{ id: 'vehicle-1', vinLast6: '000001' }],
        null
      )
    ).not.toMatch(/plate/i);
  });

  it('sends a vin_missing to dispatch instead of back to the VIN', () => {
    expect(
      vinRefusalNotice(
        [retired('vin_missing', '2026-09-09T21:41:31.000Z')],
        [{ id: 'vehicle-1', vinLast6: '000001' }],
        null
      )
    ).toBe(
      'The office has no complete VIN on file for this vehicle, so it cannot be checked here. Call dispatch.'
    );
  });

  it('sends a withdrawn vehicle to the picker, not back to the VIN', () => {
    const notice = vinRefusalNotice(
      [retired('vehicle_selection_required', '2026-09-09T21:41:31.000Z')],
      [{ id: 'vehicle-1', vinLast6: '000001' }],
      null
    );
    expect(notice).toBe(
      'The office no longer has that vehicle assigned to this load. Pick the other vehicle, or call dispatch.'
    );
    // No last six: naming a car the load no longer has is the confusion, not
    // the cure.
    expect(notice).not.toMatch(/ending/);
  });

  it('has no sentence for a reason it does not own', () => {
    expect(vinRefusalSentence('invalid_state', '000001')).toBeNull();
  });
});

/**
 * THE GUARD. It reads the two server files, never a comment about them.
 *
 * `workflow-server.ts` decides which refusals `validate-vin` can produce; the
 * route decides which HTTP status each carries. The first version of this
 * guard filtered the branch's reasons to the ones the route answers 422 for,
 * which is why `vehicle_selection_required` (409) walked straight past it and
 * kept the permanent block this module exists to remove (D-2026-0909-8).
 *
 * So it filters NOTHING. Every reason the branch can produce has to be
 * accounted for by name: retired here, in `CLEARING_REFUSAL_REASONS` (where a
 * refusal that clears on its own belongs), or in `DELIBERATELY_TERMINAL_VIN_
 * REFUSALS` (where a decision to leave one blocked has to be written down). A
 * reason in none of the three fails, because "none of the three" is exactly
 * how the defect gets in: an unnamed refusal inherits `blocked` with no retry
 * and nothing in the app ever retires it.
 */
describe('every refusal validate-vin can produce is accounted for (source guard)', () => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const SERVER = `${root}src/lib/mobile/workflow-server.ts`;
  const ROUTE = `${root}src/app/api/mobile/v1/loads/[id]/workflow/route.ts`;

  /** Comments first, or the guard can match its own explanation. */
  function code(path: string): string {
    return readFileSync(path, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^[ \t]*\/\/.*$/gm, '');
  }

  /** The braces of the `validate-vin` branch, matched rather than guessed. */
  function validateVinBranch(source: string): string {
    const marker = 'if (input.command === "validate-vin") {';
    const start = source.indexOf(marker);
    expect(start).toBeGreaterThan(-1);
    let depth = 0;
    for (let index = start + marker.length - 1; index < source.length; index += 1) {
      if (source[index] === '{') depth += 1;
      if (source[index] === '}') {
        depth -= 1;
        if (depth === 0) return source.slice(start, index + 1);
      }
    }
    throw new Error('unbalanced validate-vin branch');
  }

  /** Every reason the branch returns, in source order. */
  function branchReasons(): string[] {
    const branch = validateVinBranch(code(SERVER));
    const reasons = [...branch.matchAll(/reason:\s*"([a-z_]+)"/g)].map(
      (match) => match[1] as string
    );
    expect(reasons.length).toBeGreaterThan(0);
    return reasons;
  }

  /** The route's own case-to-status table. */
  function routeStatuses(): Map<string, number> {
    const statuses = new Map<string, number>();
    for (const match of code(ROUTE).matchAll(
      /case "([a-z_]+)":\s*\n\s*return refusal\(result\.reason,\s*(\d{3})/g
    )) {
      statuses.set(match[1] as string, Number(match[2]));
    }
    expect(statuses.size).toBeGreaterThan(0);
    return statuses;
  }

  it('both server files are on disk (C-77: never trust the index)', () => {
    expect(existsSync(SERVER)).toBe(true);
    expect(existsSync(ROUTE)).toBe(true);
  });

  it('the route answers every one of them', () => {
    // A reason with no case in the route falls through to whatever the default
    // is, and this guard would have nothing to compare a status against.
    const statuses = routeStatuses();
    expect(branchReasons().filter((reason) => !statuses.has(reason))).toEqual([]);
  });

  it('leaves no refusal unaccounted for', () => {
    const unaccounted = branchReasons().filter(
      (reason) =>
        !DRIVER_INPUT_REFUSAL_REASONS.has(reason) &&
        !CLEARING_REFUSAL_REASONS.has(reason) &&
        !DELIBERATELY_TERMINAL_VIN_REFUSALS.has(reason)
    );
    expect(unaccounted).toEqual([]);
  });

  it('retires each one under the status the route actually sends', () => {
    // The status is what the stranded sweep matches against the `http_<status>`
    // an older build wrote. A route that moves a refusal to another code has to
    // redden here rather than quietly restore the block for that reason.
    const statuses = routeStatuses();
    for (const reason of branchReasons()) {
      if (!DRIVER_INPUT_REFUSAL_REASONS.has(reason)) continue;
      expect([reason, DRIVER_INPUT_REFUSAL_STATUS.get(reason)]).toEqual([
        reason,
        statuses.get(reason),
      ]);
    }
  });

  it('claims no reason the branch cannot produce', () => {
    // The set is not a wish list: a name here that the server never sends
    // would retire a command on a refusal nobody can explain.
    const reasons = new Set(branchReasons());
    expect([...DRIVER_INPUT_REFUSAL_REASONS].filter((r) => !reasons.has(r))).toEqual([]);
  });
});
