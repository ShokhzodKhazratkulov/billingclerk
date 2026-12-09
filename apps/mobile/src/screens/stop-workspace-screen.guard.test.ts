import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Source guards for the Stop Workspace SCREEN.
 *
 * Honest about what they are: `apps/mobile` runs vitest in a `node` environment
 * with no React renderer and collects only `*.test.ts`, so a `.tsx` screen
 * cannot be rendered here. Everything this screen DECIDES is asserted for real
 * in `stop-workspace-contract.test.ts`. What follows pins the properties whose
 * violation is silent — a second source of truth, a re-added composite, a
 * minted session — each of which type-checks, lints clean, and passes every
 * behavioural test in the package.
 */
const HERE = path.dirname(new URL(import.meta.url).pathname);
// The screen PLUS the modules its own body was split into. Both moves were
// forced by the 600-line ceiling, and a guard that kept reading only the screen
// would have gone quietly green over code that had simply left the file — which
// is the same "looks covered, proves nothing" shape as an unread model field.
const SCREEN =
  readFileSync(path.join(HERE, 'stop-workspace-screen.tsx'), 'utf8') +
  readFileSync(path.join(HERE, 'stop-feedback-actions.ts'), 'utf8') +
  readFileSync(path.join(HERE, 'stop-vehicle-row.tsx'), 'utf8') +
  readFileSync(path.join(HERE, '..', 'components', 'stop-vin-gate.tsx'), 'utf8');
const CONTRACT = readFileSync(
  path.join(HERE, 'stop-workspace-contract.ts'),
  'utf8'
);
// A guard reads CODE, not prose — a source comment merely explaining a rule
// must not be able to satisfy (or trip) the guard that enforces it.
const SCREEN_CODE = SCREEN.replace(/\/\*[\s\S]*?\*\//g, '').replace(
  /\/\/.*$/gm,
  ''
);

describe('the screen decides nothing', () => {
  it('takes its rows, action, and gate from the contract', () => {
    expect(SCREEN).toMatch(/stopWorkspaceModel\(\{/);
    expect(SCREEN).toMatch(/model\.rows\.map\(/);
    expect(SCREEN).toMatch(/model\.closeout/);
  });

  it('never re-derives who is accounted for', () => {
    // `isVehicleSigned` reads a SERVER projection. A screen that consults it
    // directly answers "may the driver finish this stop" with a fact a phone in
    // a concrete garage does not have, and the footer dies exactly where it is
    // needed most. `stopAccountability` pairs it with this device's word.
    expect(SCREEN).not.toMatch(/isVehicleSigned|vehiclesAwaitingInspection/);
    expect(SCREEN).not.toMatch(/awaiting\.length\s*===\s*0/);
  });

  it('says the two authorities in ONE sentence, off the model, never a sum', () => {
    // D1-1. This screen used to narrate custody of the evidence FOUR times —
    // the progress strip's label, the row's "NOT SENT · IPHONE", the row's
    // "8 of 8 photos on this iPhone", and the feedback toast. The sentence is
    // composed once, in `stopAccountabilitySentence`, and drawn once here.
    expect(SCREEN_CODE).toMatch(/model\.accountabilityLine/);
    expect(SCREEN_CODE).not.toMatch(/VehicleProgressStrip/);
    // The one arithmetic this screen must never contain.
    expect(SCREEN).not.toMatch(/confirmed\s*\+\s*locallyAccounted/);
    // …and no second phrasing of it, assembled locally out of the counts.
    // (The feedback toast in `stop-feedback-actions.ts` says "Feedback saved
    // on this iPhone" about a DIFFERENT event, transiently, and is pinned by
    // its own guard below — it is not a second account of the manifest.)
    expect(SCREEN_CODE).not.toMatch(/confirmed by the office|still only on this/);
  });

  it('wears a badge only when it names a real exception (spec §0)', () => {
    // "Open" sat in the header of every open stop, forever, next to a title
    // that already said which stop it was. The only badge left is the
    // terminal one, and the model decides it.
    expect(SCREEN_CODE).toMatch(/badgeLabel=\{model\.headerBadge/);
    expect(SCREEN_CODE).not.toMatch(/'Open'/);
  });

  it('opens the body with the object, not an overline restating the header', () => {
    // Spec §1: this is a PUSHED screen under the native title "This stop".
    // "DELIVERY STOP" above "Raleigh, NC" was the header said twice.
    expect(SCREEN_CODE).toMatch(/eyebrow=""/);
    expect(SCREEN_CODE).not.toMatch(/Delivery stop|Pickup stop/);
  });

  it('never stacks two full-width slabs at the decision point (spec §5)', () => {
    // D1-4: a live blue "Start first vehicle" over a dead grey "Complete
    // delivery" of exactly the same size. While the gate is shut the closeout
    // is the REASON LINE only; the slab returns when it can actually be
    // tapped.
    expect(SCREEN_CODE).toMatch(/model\.closeout\.enabled \? \(/);
    expect(SCREEN_CODE).not.toMatch(/disabled=\{!model\.closeout\.enabled\}/);
    // The reason itself is the pattern's best half and stays.
    expect(SCREEN_CODE).toMatch(/model\.closeout\.reason/);
  });
});

describe('a VIN fragment is drawn as a fragment (D1-5)', () => {
  // Classifier A, production-visible on three screens: `VIN R10482` reads as
  // a whole VIN and is six characters of one. A gate pass, a bill of lading
  // and a damage claim are each matched on seventeen. The ellipsis form is
  // the app's existing idiom — `loadIdentitySummary` has drawn it that way
  // since load detail was rebuilt — and this pins the class, not the site.
  const CONTRACTS = readdirSync(HERE)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name) => path.join(HERE, name))
    .concat([path.join(HERE, '..', 'inspection', 'stop-closeout-model.ts')]);

  it('never emits a bare `VIN ${…last6}` anywhere a contract writes copy', () => {
    for (const file of CONTRACTS) {
      const source = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      expect(
        { file: path.basename(file), bare: /VIN \$\{[^}]*ast6/.test(source) }
      ).toEqual({ file: path.basename(file), bare: false });
    }
  });

  it('carries the spaced-digit accessibility label onto the row', () => {
    // "VIN …R10482" read aloud is gibberish; the digits go out spaced, the
    // same way `load-detail-contract.ts` does it.
    expect(CONTRACT).toMatch(/vinAccessibility/);
    expect(SCREEN_CODE + CONTRACT).toMatch(/vinAccessibilityLabel/);
  });
});

describe('the closeout', () => {
  it('opens the Closeout rather than completing the stop in place', () => {
    // The driver reads what they are asserting — the condition claim, the COD
    // state, the blockers — before the load advances. The workspace owns the
    // GATE on that footer; it does not own the assertion.
    expect(SCREEN).toMatch(/stopCloseoutRoute\(load\.id\)/);
    expect(SCREEN).not.toMatch(/assertStopCloseout/);
  });

  it('sends no composite command of its own', () => {
    // `workflow-server.ts` validates `z.enum(DRIVER_WORKFLOW_COMMANDS)` — the
    // eight legacy names — and no composite executor exists in `src/`. A 400
    // classifies as `blocked` with `nextAttemptAt: null`, terminal for the life
    // of the install. The composite ships WITH its server half or not at all.
    expect(SCREEN).not.toMatch(/complete-pickup|complete-delivery/);
    expect(SCREEN).not.toMatch(/executeWorkflow|stopCloseoutCommand/);
  });

});

describe('opening a vehicle', () => {
  it('reads the session rather than creating one', () => {
    // `loadSession` returns an in-memory session when none is stored and
    // persists nothing. Any minting call here would write a durable session for
    // every car the driver merely tapped, and `locallyAccountedVehicleIds` and
    // the condition counts both walk that store.
    expect(SCREEN).toMatch(/await loadSession\(load\.id, phase, row\.vehicleId\)/);
    expect(SCREEN).not.toMatch(/saveSession|mutateStore|ensureCommand/);
  });

  it('keeps the Photos fallback reachable in the Simulator', () => {
    // `stopVehicleEntry(…, false)` is the only reason the owner-contract matrix
    // can drive this screen at all: the Simulator has no camera.
    expect(SCREEN_CODE).toMatch(
      /stopVehicleEntry\(\s*Boolean\(Device\.isDevice\),\s*row\.photosComplete\s*\)/
    );
    expect(SCREEN).toMatch(/inspectionRoute\(/);
  });

  it('routes on the ROW coverage, not on the device alone', () => {
    // THE DEVICE DEFECT, in guard form. `stopVehicleEntry(Boolean(Device.isDevice))`
    // — the one-argument call — sent every tap on a physical iPhone into the
    // camera and left `inspection-screen.tsx` (thumbnails, odometer,
    // conditions, signature, Finish) with no reachable entry at all. tsc would
    // catch the arity today; this pins the ARGUMENT, because passing a constant
    // (`stopVehicleEntry(Boolean(Device.isDevice), false)`) type-checks, keeps
    // every contract test green, and restores the bug exactly.
    expect(SCREEN_CODE).toContain('row.photosComplete');
    expect(SCREEN_CODE).not.toMatch(
      /stopVehicleEntry\(\s*Boolean\(Device\.isDevice\)\s*\)/
    );
  });
});

describe('photo coverage is measured, drawn, and routed on', () => {
  it('feeds the model a real coverage map rather than an empty one', () => {
    // A `new Map()` passed straight through would type-check, keep the whole
    // suite green, and reproduce the defect: every row uncovered, every tap
    // back into the camera. The derivation is `photoCoverageByVehicle`, over
    // the `sessionsForStop` read the feedback host already makes.
    expect(SCREEN_CODE).toMatch(
      /photoCoverageByVehicle\(\s*sessions,\s*load\.id,\s*manifestIds\s*\)/
    );
    expect(SCREEN_CODE).toMatch(/photoCounts,/);
  });

  it('re-reads coverage on FOCUS, not once on mount', () => {
    // Coming back from the camera with two more photos is precisely what
    // changed while the driver was away. A mount-only read leaves the row
    // claiming the count it had before they walked to the car.
    const focus = SCREEN_CODE.indexOf('useFocusEffect');
    expect(focus).toBeGreaterThan(-1);
    expect(SCREEN_CODE.indexOf('setPhotoCounts')).toBeGreaterThan(focus);
  });

  it('draws the coverage line the contract wrote, and derives no wording of its own', () => {
    expect(SCREEN_CODE).toContain('row.photoLabel');
    // No second copy of "N of 8". The sentence is owner copy and lives in
    // STOP_WORKSPACE_COPY; a template literal here would drift from it.
    expect(SCREEN_CODE).not.toMatch(/of \$\{[^}]*photoTotal/);
    expect(SCREEN_CODE).not.toMatch(/photoCount\s*\}\s*\/\s*\{/);
  });
});

describe('the contract stays free of the store and the server', () => {
  it('imports neither', () => {
    // C-8: a `"use client"`-equivalent boundary violation here breaks
    // `npm run build` while tsc and vitest stay green. The contract is also the
    // module the node tests import, so a durable-store import would drag
    // ExpoSQLiteStorage into a plain node run.
    expect(CONTRACT).not.toMatch(/@\/inspection\/(store|repository)/);
    expect(CONTRACT).not.toMatch(/from '@billingclerk\/shared\/db|with-org|pg'/);
  });
});

describe('the Stop Feedback sheet — hosted once per stop, never per session (A14)', () => {
  it('gates visibility through the pure contract, not a per-session check', () => {
    // The bug this replaces: `finishQueuedAt`, `feedback.answer` and
    // `feedback.dismissedAt` are SESSION fields, one session per vehicle per
    // phase. A host that reads a single session's `finishQueuedAt` directly —
    // the way `inspection-screen.tsx`'s per-vehicle recovery check legitimately
    // does — would show the sheet nine times on a nine-car pickup. This screen
    // must route through `stopFeedbackMayRender`, which reasons over EVERY
    // session of the stop at once.
    expect(SCREEN).toMatch(/stopFeedbackMayRender\(/);
    expect(SCREEN).not.toMatch(/stored\.finishQueuedAt/);
  });

  it('writes the dismissal across the whole stop, never one session', () => {
    // `dismissStopFeedbackForStop` takes the load, phase and manifest — never
    // a single session — so Skip cannot leave a sibling car's session ready to
    // reopen the sheet the moment the driver taps into it next.
    // `load.id` or `loadId` — the binding changed when these two actions moved
    // to `stop-feedback-actions.ts`. What is pinned is the SHAPE the guard
    // exists for: the load, the phase and the whole manifest, never a session.
    expect(SCREEN).toMatch(
      /dismissStopFeedbackForStop\(\s*(?:load\.id|loadId),\s*phase,\s*manifestIds\s*\)/
    );
    expect(SCREEN).not.toMatch(/dismissStopFeedback\(sessionRef/);
  });

  it('never calls the workflow API directly — the outbox carries the send', () => {
    // Restated from "the closeout" above, for the feedback host specifically:
    // this screen only ever queues durable commands. The mounted sync
    // provider is the one caller of the workflow executor for every session's
    // commands, feedback included. Comments stripped first (rule 4) — the
    // guard must not be satisfied, or tripped, by a source comment merely
    // explaining the rule.
    expect(SCREEN_CODE).not.toMatch(/executeWorkflow/);
  });

  it('does not gate the rest of the screen behind the sheet', () => {
    // The Modal overlays the content; it must never replace it. A driver who
    // ignores the prompt still has the ordinary Stack back navigation — ONLY
    // Skip/Submit closing the sheet would strand them behind a modal with no
    // other way out.
    expect(SCREEN_CODE).not.toMatch(/if \(feedbackVisible\)/);
    expect(SCREEN_CODE).not.toMatch(/feedbackVisible\s*\?\s*null/);
    expect(SCREEN_CODE).not.toMatch(/feedbackVisible\s*&&\s*!/);
  });

  it('never blames reconnection for a send the next sync pass carries (C-31 shape)', () => {
    // `submitStopFeedback`'s success toast used to say "...queued for
    // reconnection" — false the moment the phone has signal, since what
    // actually gates the send is the OfflineSyncProvider's next pass, not
    // connectivity. Simulator-run gatekeeper finding, same shape as the
    // finishMessage fix this slice already made.
    expect(SCREEN_CODE).toMatch(
      /Feedback saved on this \$\{platformDeviceName\}\. It sends with the next sync\./
    );
    expect(SCREEN_CODE).not.toMatch(/queued for reconnection/);
  });
});
