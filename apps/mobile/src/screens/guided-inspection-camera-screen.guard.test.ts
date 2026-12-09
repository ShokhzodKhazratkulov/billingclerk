import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PHOTO_ANGLES } from '@billingclerk/shared/inspection-shared';
import { nextRequiredAngleAfter } from '@/inspection/guided-camera-contract';

/**
 * Source guards for the GUIDED CAMERA's handoff to review.
 *
 * `apps/mobile` runs vitest with `environment: 'node'` and collects only
 * `*.test.ts`, so this `.tsx` screen cannot be rendered here — the same honest
 * limitation `stop-workspace-screen.guard.test.ts` states. What these pin is the
 * property whose violation is SILENT and was measured on a real iPhone: capture
 * completes the eight-angle checklist, and the driver is left standing in the
 * camera with no route to the thumbnails, the odometer, the conditions or the
 * signature — every one of which lives on `inspection-screen.tsx`, whose only
 * other entry A13 deliberately removed. tsc, lint and every unit test stayed
 * green through all of it; the only symptom was a driver who could not finish a
 * car whose photos had all saved correctly.
 *
 * The DECISION half — when the sequence is complete — is real behaviour and is
 * asserted below against `nextRequiredAngleAfter` itself, not against text.
 */
const HERE = path.dirname(new URL(import.meta.url).pathname);
const SOURCE = readFileSync(
  path.join(HERE, 'guided-inspection-camera-screen.tsx'),
  'utf8'
);
// A guard reads CODE. Comments are stripped before every match, positive and
// negative alike: a negative that reads unstripped reddens on its own
// explaining comment, and a positive that reads unstripped stays green over a
// deleted call whose comment still names it.
const CODE = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

describe('the completion signal this handoff hangs on', () => {
  it('is null exactly when the required set is covered', () => {
    // Behavioural, not textual. If this ever stops returning null at full
    // coverage, the handoff below silently never fires and the driver is
    // stranded again with a green suite.
    expect(nextRequiredAngleAfter(PHOTO_ANGLES[PHOTO_ANGLES.length - 1], PHOTO_ANGLES))
      .toBeNull();
    expect(
      nextRequiredAngleAfter(PHOTO_ANGLES[0], PHOTO_ANGLES.slice(0, -1))
    ).toBe(PHOTO_ANGLES[PHOTO_ANGLES.length - 1]);
  });
});

describe('capture hands the driver on to review when coverage completes', () => {
  it('navigates to the inspection screen instead of parking in the camera', () => {
    expect(CODE).toMatch(
      /router\.replace\(\s*inspectionRoute\(\s*loadId,\s*phase,\s*vehicleId \?\? undefined,\s*subject\.identity\.tripScope \?\? undefined\s*\)/
    );
  });

  it('hangs the handoff on the auto-advance branch, not on a fresh derivation', () => {
    // One source of truth for "the sequence is finished": the same `nextAngle`
    // the rail already advances on. A second derivation here would drift from
    // the rail, and the drift is silent — both type-check and the wrong one
    // merely strands the driver or leaves the car mid-checklist.
    expect(CODE).toMatch(
      /if \(nextAngle\) \{\s*setCurrentAngle\(nextAngle\);\s*\} else \{/
    );
  });

  it('REPLACES rather than pushes, so Back does not re-enter a finished camera', () => {
    expect(CODE).not.toMatch(/router\.push\(\s*inspectionRoute/);
  });

  it('never fires for a close-up', () => {
    // A close-up documents a condition mark, carries no angle slot, satisfies
    // no required angle and must leave the driver in the camera to shoot the
    // next one. Its branch RETURNS before the checklist path — pinning that
    // early return is what keeps one shot of a dent from ending the session.
    const body = CODE.slice(CODE.indexOf('const capture ='));
    const closeUpBranch = body.indexOf('if (closeUpFor)');
    const handoff = body.indexOf('router.replace');
    expect(closeUpBranch).toBeGreaterThan(-1);
    expect(handoff).toBeGreaterThan(closeUpBranch);
    expect(body.slice(closeUpBranch, handoff)).toMatch(/\breturn;/);
  });
});

describe('the shutter still reads as pressed', () => {
  it('composes its ready/working opacity with the press state', () => {
    // `FieldPressable` applies the caller's `style` LAST. A flat array carrying
    // its own `opacity` therefore lands on top of the pressed block and erases
    // its feedback — the one control a driver taps eight times per car looked
    // dead under the thumb. A style FUNCTION is what survives.
    expect(CODE).toMatch(/style=\{\(\{ pressed \}\) => \[\s*styles\.shutter/);
    expect(CODE).toMatch(/pressed \? mobileMotion\.pressedOpacity : 1/);
  });

  it('does not re-flatten the shutter style', () => {
    // Anchored on the comma so it cannot be satisfied — or tripped — by
    // `styles.shutterInner`, which is a legitimate flat array on the ring's
    // inner disc and merely shares this prefix.
    expect(CODE).not.toMatch(/style=\{\[\s*styles\.shutter,/);
  });
});

describe('the capture and transport path is untouched by the handoff', () => {
  it('still enqueues exactly one photo per shutter press, through the repository', () => {
    // This file is provenance-audited and the handoff is a NAVIGATION change.
    // Any write-path edit smuggled in beside it would ride a release whose
    // source digest was re-pinned for a routing fix.
    expect(CODE.match(/await enqueuePhoto\(/g)).toHaveLength(2);
    expect(CODE).not.toMatch(/fetch\(|uploadAsync|syncInspectionSession/);
  });
});
