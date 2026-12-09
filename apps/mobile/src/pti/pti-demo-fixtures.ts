import { ptiTemplateSeed } from '@billingclerk/shared/pti-templates';
import type { PtiType } from './pti-domain';
import type { PtiHistoryRow, PtiTodayResponse } from './pti-schemas';

function localDay(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

const seed = ptiTemplateSeed('CarHaulTruck');
// `version` is a PER-ORG sequence the server mints at seed time (max+1), so
// the frozen content no longer carries one — the demo pins 1, its own org's
// first and only template. `contentVersion` is what the renderer branches on.
const template = {
  ...seed,
  version: 1,
  id: 'demo-pti-carhaul-v2',
};

/**
 * WHAT THE DEMO'S OWN PTI SUBMISSIONS DID, held in memory.
 *
 * The defect (smoke 2026-09-08, finding 16): `demoPtiToday()` was a CONSTANT.
 * A tester could complete all 49 checks, sign, watch "Inspection logged", tap
 * Done — and Today still read "49 checks · Due now". Two different completed
 * driver actions reporting themselves as not done is what made finding 15 look
 * like a cache bug rather than two separate ones.
 *
 * Module-level and in-memory ON PURPOSE, the same shape and lifetime as
 * `DemoLoadOverridesStore`: the demo's baseline IS "what a fresh process
 * shows", so this must reset with the process exactly like the load overrides
 * do. Persisting it would recreate C-48 in a new store.
 */
interface DemoPtiSubmission {
  type: PtiType;
  inspectionId: string;
  shiftDate: string;
  at: string;
}

const demoPtiSubmissions = new Map<PtiType, DemoPtiSubmission>();

/**
 * Record a demo PTI submission. Called from the demo branch of the PTI submit
 * path (`pti-sync.ts`), which is the ONE place that knows a submission was
 * actually accepted — never from the screen that tapped Submit (C-4: the
 * banner flips from a real sync outcome, not from local optimism).
 */
export function recordDemoPtiSubmission(
  type: PtiType,
  inspectionId: string,
  at: string = new Date().toISOString()
): void {
  demoPtiSubmissions.set(type, {
    type,
    inspectionId,
    shiftDate: localDay(),
    at,
  });
}

/** Back to the fixture baseline. Exported for tests and for any future demo
 *  reset; the process boundary is the only other thing that clears this. */
export function resetDemoPti(): void {
  demoPtiSubmissions.clear();
}

function completion(type: PtiType) {
  const submission = demoPtiSubmissions.get(type);
  return {
    completed: submission !== undefined,
    inspectionId: submission?.inspectionId ?? null,
  };
}

/**
 * YESTERDAY'S REPORT, so the 396.13(b) gate is drivable in demo.
 *
 * One NeedsRepair defect the shop has already certified repaired, and one the
 * shop has not touched — the two certification states a driver has to tell
 * apart before deciding "confirm" or "still present". Without a fixture like
 * this the gate is unreachable in the only engine the Simulator matrix can
 * drive, and an unreachable screen is an untested one (the lesson of the
 * sim-only routing bug that made inspection review unreachable, 2026-08-17).
 *
 * The item keys are REAL v2 keys (`CARHAUL_V2_SECTIONS`), so "still present"
 * actually lands on a row the walk renders — a made-up key would carry
 * forward into nothing and the gate would look like it worked.
 */
function demoPriorReport(): NonNullable<
  PtiTodayResponse['equipmentOptions'][number]['lastInspection']
> {
  const submitted = demoPtiSubmissions.get('PreTrip');
  // Once the tester files today's pre-trip, THAT becomes the last report — and
  // it is clean, so the gate steps aside and the walk shows the muted
  // "Last report: clean" line instead. Both paths in one demo session.
  if (submitted) {
    return {
      id: submitted.inspectionId,
      type: 'PreTrip',
      shiftDate: submitted.shiftDate,
      completedAt: submitted.at,
      driverName: 'You',
      safeToOperate: true,
      defects: [],
    };
  }
  return {
    id: 'demo-pti-prior-1',
    type: 'PostTrip',
    shiftDate: localDay(),
    completedAt: new Date(Date.now() - 14 * 60 * 60 * 1000).toISOString(),
    driverName: 'M. Reed',
    safeToOperate: true,
    defects: [
      {
        id: 'demo-pti-defect-1',
        sectionKey: 'walk_around',
        itemKey: 'lights_reflectors',
        label: 'Lights, reflectors and conspicuity tape',
        severity: 'NeedsRepair',
        status: 'Repaired',
        note: 'Right rear marker lamp out.',
        resolvedAt: new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString(),
        resolutionNote: 'Replaced the lamp and the pigtail.',
      },
      {
        id: 'demo-pti-defect-2',
        sectionKey: 'walk_around',
        itemKey: 'suspension_frame',
        label: 'Suspension, airbags and frame',
        severity: 'Minor',
        status: 'Open',
        note: 'Weep at the driver-side airbag fitting.',
        resolvedAt: null,
        resolutionNote: null,
      },
    ],
  };
}

export function demoPtiToday(): PtiTodayResponse {
  const lastInspection = demoPriorReport();
  return {
    ok: true,
    shiftDate: localDay(),
    today: {
      preTrip: completion('PreTrip'),
      postTrip: completion('PostTrip'),
    },
    streak: 12,
    equipmentOptions: [
      {
        id: 'trip:demo-trip-10482',
        truckId: 'demo-truck-101',
        truckUnitNumber: 'Truck 101',
        trailerId: 'demo-trailer-7',
        trailerUnitNumber: 'Trailer 7',
        tripId: 'demo-trip-10482',
        equipmentType: 'CarHaulTruck',
        templateId: template.id,
        label: 'Truck 101 + Trailer 7 · assigned trip',
        lastInspection,
        // Server-derived in production (`getPtiToday`): true only while the
        // last report still lists defects that apply to today's combination.
        reviewRequired: lastInspection.defects.length > 0,
      },
    ],
    templates: [template],
    template,
  };
}

/**
 * M-40 (task 7): `usePtiHistory` hardcoded `inspections: []` in demo, so the
 * success screen's "View inspection history" was a dead end — there was
 * never anything to show. Reading back the tester's own just-submitted draft
 * does not help: `pti-success-screen.tsx` discards it (`discardDraftIfFullySynced`)
 * on the same screen, before "View inspection history" is ever tapped. Same
 * unit (`demo-truck-101` / `demo-trailer-7`) as `demoPtiToday`'s equipment
 * option, so the two fixtures read as one demo fleet rather than two.
 */
export function demoPtiHistory(): PtiHistoryRow[] {
  return [
    // The tester's OWN submissions first — newest work at the top, the way the
    // server orders its history — then the seeded row beneath them.
    ...[...demoPtiSubmissions.values()]
      .sort((left, right) => right.at.localeCompare(left.at))
      .map((submission) => ({
        id: submission.inspectionId,
        type: submission.type,
        truckId: 'demo-truck-101',
        trailerId: 'demo-trailer-7',
        tripId: 'demo-trip-10482',
        truckLabelSnapshot: 'Truck 101',
        trailerLabelSnapshot: 'Trailer 7',
        equipmentLabel: 'Truck 101 + Trailer 7',
        shiftDate: submission.shiftDate,
        defectCount: 0,
        flaggedQuick: false,
        hasDefects: false,
        safeToOperate: true,
        durationSec: 0,
      })),
    {
      id: 'demo-pti-history-1',
      type: 'PreTrip',
      truckId: 'demo-truck-101',
      trailerId: 'demo-trailer-7',
      tripId: 'demo-trip-10482',
      truckLabelSnapshot: 'Truck 101',
      trailerLabelSnapshot: 'Trailer 7',
      equipmentLabel: 'Truck 101 + Trailer 7',
      shiftDate: localDay(),
      defectCount: 0,
      flaggedQuick: false,
      hasDefects: false,
      safeToOperate: true,
      durationSec: 246,
    },
  ];
}
