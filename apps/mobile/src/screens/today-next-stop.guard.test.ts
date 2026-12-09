import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { stopIdentity } from '@/domain/stop';
import type { MobileLoad } from '@/domain/types';

/**
 * Guards for the Today NEXT STOP card.
 *
 * Everything the card DECIDES is asserted in `today-next-stop-contract.test.ts`.
 * These pin the two things a text guard can see and a behavioural test cannot:
 * the date formatter this card must never use, and the order of the two cards
 * on the Today tab.
 */
const HERE = path.dirname(new URL(import.meta.url).pathname);
const CARD = readFileSync(path.join(HERE, 'today-next-stop.tsx'), 'utf8');
const TODAY = readFileSync(path.join(HERE, 'today-screen.tsx'), 'utf8');
/**
 * The card with its comments removed.
 *
 * The C-31 check below looks for words the driver must never SEE. The comments
 * explain why those words are absent, and matching them would make the guard
 * fail on its own explanation — which teaches the next author to delete the
 * explanation rather than keep the property.
 */
const CARD_CODE = CARD.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

describe('the day label', () => {
  it('is UTC, so a US driver is never shown the previous day', () => {
    // `pickupDate` is a day-grain column written at UTC midnight
    // (`src/lib/loads/create.ts`), and a local-timezone `Intl` formatter turns
    // 2026-08-15T00:00:00Z into Aug 14 for every US time zone. The card takes
    // its label from `stopIdentity`, which already formats in UTC; this is the
    // regression pin.
    const previousTz = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      const load = {
        origin: 'Manheim Newburgh',
        destination: 'Richmond, VA',
        originAddress: null,
        destinationAddress: null,
        originContact: null,
        destinationContact: null,
        originLat: null,
        originLng: null,
        destLat: null,
        destLng: null,
        pickupDate: '2026-08-15T00:00:00.000Z',
        deliveryDate: null,
        promisedDeliveryDate: null,
        pickupNotes: null,
        deliveryNotes: null,
        vehicles: [],
      } as unknown as MobileLoad;
      expect(stopIdentity(load, 'Pickup').dayLabel).toContain('15');
      expect(stopIdentity(load, 'Pickup').dayLabel).not.toContain('14');
    } finally {
      process.env.TZ = previousTz;
    }
  });

  it('never reaches for the local-timezone formatter', () => {
    expect(CARD).not.toMatch(/\bformatDate\b/);
  });
});

describe('what the card refuses to draw', () => {
  it('states no time, window or ETA', () => {
    // No appointment-window column, no ETA column and no routing service exists
    // in this system. Drawing one is a fabricated signal (C-31).
    expect(CARD_CODE).not.toMatch(/\bETA\b|appointment|arriv\w* by/i);
  });
});

describe('the arrival action', () => {
  it('fires in place, with a coordinate, and does not navigate', () => {
    // The driver is standing at the gate with the phone in one hand. A push
    // between them and the only thing they came to do is the whole reason this
    // card exists.
    const run = CARD.slice(CARD.indexOf('const runAction'));
    const body = run.slice(0, run.indexOf('} catch (cause)'));
    expect(body).toMatch(/captureLocation: action\.captureLocation/);
    // DURABLE, and this is the assertion that keeps it that way. The command
    // path must go through the outbox — a direct `executeWorkflow` here is the
    // exact regression this slice removed: the tap, and the seventeen typed VIN
    // characters behind it, die with the process on a dead radio.
    expect(body).toMatch(/queueWorkflow\(load\.id, action\.command/);
    expect(body).not.toMatch(/executeWorkflow\(/);
    // The only navigations in the action are the `open` early return and the
    // non-retryable refusal, both above the command path.
    expect(body.lastIndexOf('router.push')).toBeLessThan(
      body.indexOf('queueWorkflow')
    );
  });
});

describe('the Today tab order', () => {
  it('puts the next stop above the PTI card', () => {
    // `PtiTodayCard` returns null while its query is pending, so above the
    // primary action it reflowed the driver's one button on every cold start.
    expect(TODAY.indexOf('<TodayNextStop')).toBeLessThan(
      TODAY.indexOf('<PtiTodayCard />')
    );
  });

  it('no longer offers a pill that only opened the load record', () => {
    expect(TODAY).not.toMatch(/NextStopInstrument/);
  });
});

/**
 * C-2/C-44 adjacent: a control that runs and reports nothing is
 * indistinguishable from one that does not run at all. The smoke run recorded
 * "tapped Sync: NOTHING happens ... confirmed dead/inert control" against a
 * button that WAS calling `retryNow` — it just dropped the promise.
 *
 * The exemption is named, not implied: `stop-closeout-screen.tsx` still fires
 * and forgets, and that file belongs to another package in this wave.
 */
describe('every retry control consumes the promise it starts', () => {
  const RETRY_CALL_SITES = [
    path.join(HERE, 'today-next-stop.tsx'),
    path.join(HERE, '..', 'components', 'driver-workflow-panel.tsx'),
  ];
  const AWAIT_PENDING = new Set([path.join(HERE, 'stop-closeout-screen.tsx')]);

  it('awaits retryNow rather than firing and forgetting it', () => {
    for (const file of RETRY_CALL_SITES) {
      const source = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      const calls = [...source.matchAll(/(\S*\s?)retryNow\(/g)].map(
        (match) => match[0]
      );
      expect(calls.length, file).toBeGreaterThan(0);
      for (const call of calls) {
        // `void retryNow(...)` is the exact shape that produced the dead
        // button: the pass runs, and nothing on screen ever hears about it.
        expect(call, `${file}: ${call}`).not.toMatch(/void\s+retryNow\(/);
      }
      expect(source, file).toMatch(/await retryNow\(/);
      // And the awaited result has to become state, or the await changes
      // nothing a driver can see.
      expect(source, file).toMatch(/setRetryPhase\('pending'\)/);
      expect(source, file).toMatch(/setRetryPhase\('settled'\)/);
    }
  });

  it('documents the one call site that has not been fixed yet', () => {
    expect(AWAIT_PENDING.size).toBeLessThanOrEqual(1);
  });
});

describe('the blocker line', () => {
  it('is drawn as a signal, not as another meta sentence', () => {
    // It used to render in plain instrument ink between the facility hours and
    // the primary — the same weight as "Dealer receiving closes at 5:00 PM"
    // for the one line saying the driver cannot proceed. Amber is the spec's
    // needs-you-now signal (§4).
    expect(CARD_CODE).toMatch(/containerFor\(field, 'warning'\)/);
    expect(CARD_CODE).toMatch(/<BlockerLine/);
    // Above the primary, always: the driver reads the blocker before the
    // button that the blocker refuses.
    expect(CARD_CODE.indexOf('<BlockerLine')).toBeLessThan(
      CARD_CODE.indexOf('<FieldAction')
    );
  });

  it('no longer offers a second control that only reopens the stop', () => {
    // "Report problem" pushed the SAME route as the primary and was the app's
    // only underlined text. The durable delay path (`queueDelayReport`) has no
    // UI anywhere, so the link reported nothing — see this package's report.
    expect(CARD_CODE).not.toMatch(/reportProblem/);
  });
});

describe('the driver Today header badge', () => {
  it('sends a tone with every label, so Off duty is never drawn green', () => {
    expect(TODAY).toMatch(/badgeTone=\{availability\.tone\}/);
    expect(TODAY).toMatch(/driverAvailabilityBadge\(/);
  });

  it('clears the tab bar at the bottom of the scroll', () => {
    expect(TODAY).toMatch(/paddingBottom: mobileLayout\.bottomClearance/);
  });
});
