import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { LARGE_TEXT_STACK_SCALE } from '@/design/foundation';

// `foundation.ts` imports `useColorScheme` from 'react-native' at module scope
// for `useMobilePalette()`. This file never calls it, but the import still has
// to resolve on plain node — the same mock every other suite that pulls from
// `./foundation` uses (contrast-gate.test.ts, foundation.test.ts).
vi.mock('react-native', () => ({ useColorScheme: () => 'light' }));

/**
 * Source guards for the condition diagram SCREEN.
 *
 * These are text guards and they are honest about it: `apps/mobile` runs vitest
 * in a `node` environment with no React renderer and matches only `.ts`, so a
 * `.tsx` screen cannot be rendered here at all. What follows pins the two
 * structural properties whose violation is silent — a wrong coordinate and a
 * stale mark id both type-check, lint clean, and pass every unit test in this
 * package. The Simulator run is what proves the runtime.
 */
const HERE = path.dirname(new URL(import.meta.url).pathname);
const SCREEN = readFileSync(
  path.join(HERE, 'condition-diagram-screen.tsx'),
  'utf8'
);
const CAMERA = readFileSync(
  path.join(HERE, 'guided-inspection-camera-screen.tsx'),
  'utf8'
);
/**
 * Comments stripped, and EVERY assertion below runs against the stripped text —
 * the negatives and the positives alike.
 *
 * A negative that reads unstripped reddens on its own explaining comment. A
 * POSITIVE that reads unstripped is worse and less obvious: delete the call it
 * pins, leave a comment that still names it — which is what a considerate
 * deletion looks like — and the assertion stays green over code that is gone.
 * Both halves of a text guard have to read code.
 */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}
const SCREEN_CODE = code(SCREEN);
const CAMERA_CODE = code(CAMERA);

describe('the screen holds no panel geometry', () => {
  it('keeps no screen-level size, which is the PR 355 defect in structural form', () => {
    // A sedan side panel is 2.91:1 and its front 1.35:1. Feed one size to both
    // and `normalizeTap` still returns a coordinate inside 0..1 — it does not
    // return null, it records a different panel of the car. Only per-panel
    // measurement makes that unrepresentable, so the screen must not own one.
    expect(SCREEN_CODE).not.toMatch(/setSize|onLayout|nativeEvent\.layout/);
  });

  it('renders one panel component per view rather than laying panels out itself', () => {
    expect(SCREEN_CODE).toMatch(/conditionPanels\(bodyType\)\.map\(/);
    expect(SCREEN_CODE).toMatch(/<ConditionDiagramPanel/);
    // The screen must not reach for artwork or the letterbox maths; both belong
    // to the panel, beside the rect the tap is resolved against.
    expect(SCREEN_CODE).not.toMatch(/outlineRect|FRAME_ASSETS|aspectRatio/);
  });
});

describe('no mark id survives a mutation', () => {
  it('reads the saved id back out of the session the repository RETURNED', () => {
    // A mark's local id is stable only until its first send attempt; after
    // that, an edit tombstones the original and mints a replacement. The
    // close-up route param is the highest-consequence value in this PR —
    // `upload-evidence` sits inside the uploadsDone barrier — so it must be
    // derived, never remembered.
    expect(SCREEN_CODE).toMatch(/resolveSavedMarkId\(\s*liveConditionMarks\(next\)/);
  });

  it('passes that derived id to the camera, and nothing else', () => {
    const push = SCREEN_CODE.slice(SCREEN_CODE.indexOf('guidedInspectionCameraRoute('));
    const call = push.slice(0, push.indexOf('as unknown as Href'));
    expect(call).toContain('savedId');
    expect(call).not.toMatch(/target\.markId|editingMark/);
  });

  it('makes the camera resolve the param against the session it just read', () => {
    // The receiving half of the same contract. Seeding close-up mode straight
    // from the route param trusts an id that may have been superseded while the
    // driver was walking to the car; `enqueuePhoto` would then refuse at the
    // shutter. Resolving it against the stored session first means the worst
    // case is ordinary checklist capture, which is safe.
    expect(CAMERA_CODE).toMatch(
      /liveConditionMarks\(stored\)\.find\(\s*\(item\) => item\.id === requestedCloseUpMarkId/
    );
    expect(CAMERA_CODE).not.toMatch(/setCloseUpFor\(\{ id: requestedCloseUpMarkId/);
  });

  it('never re-reads a mark id out of the editor target for the camera', () => {
    expect(SCREEN_CODE).toContain('resolveSavedMarkId(');
  });

  it('leaves the camera with no way to open a condition form of its own', () => {
    // The owner replaced the angle-bound in-camera sheet with a standalone
    // whole-vehicle diagram. A second entry point would put two surfaces on the
    // same rows, one of them blind to four fifths of the car.
    expect(CAMERA_CODE).not.toMatch(/ConditionMarkSheet|sheetOpen|enqueueConditionMark/);
  });
});

describe('the exit is gated, and the screen decides none of it', () => {
  it('takes every action-bar decision from the contract module', () => {
    // The screen is a `.tsx` and this package has no renderer, so a rule left
    // inline is untestable by construction. The component must have no other
    // source for `canAttest`, the refusal sentences, or the exit answer.
    expect(SCREEN_CODE).toContain('conditionActionModel(');
    expect(SCREEN_CODE).toContain('action.exitSatisfied');
    expect(SCREEN_CODE).toContain('action.canAttest');
    // No second copy of the rule. A local re-derivation here is exactly the
    // drift the contract module exists to prevent.
    expect(SCREEN_CODE).not.toMatch(/noDamageAt !== null \|\||liveMarks > 0 \|\|/);
  });

  it('refuses Done instead of navigating when nothing was stated', () => {
    // `router.back()` must sit BEHIND the gate. A Done that always navigates and
    // merely shows a message is the display-only guard, defect class C-2.
    const done = SCREEN_CODE.slice(SCREEN_CODE.indexOf('const done = ()'));
    const body = done.slice(0, done.indexOf('};'));
    expect(body).toContain('if (!action.exitSatisfied)');
    expect(body.indexOf('exitSatisfied')).toBeLessThan(body.indexOf('router.back()'));
    expect(body).toContain('return;');
  });

  it('puts the clean claim behind a modal confirmation (owner ruling 3)', () => {
    // The owner overruled "no dialog": the attestation is a deliberate second
    // act because it is what goes on a legal document.
    expect(SCREEN_CODE).toContain('confirmDeliberateAction(');
    expect(SCREEN_CODE).toContain('NO_DAMAGE_CONFIRMATION.message');
    // `attestNoDamage` may only be reached from inside the confirmation.
    const attest = SCREEN_CODE.slice(SCREEN_CODE.indexOf('const attest = ()'));
    const body = attest.slice(0, attest.indexOf('\n  };'));
    expect(body.indexOf('confirmDeliberateAction(')).toBeLessThan(
      body.indexOf('attestNoDamage(')
    );
    expect(body).toContain('onConfirm:');
    // Not the destructive style: iOS paints that red, which tells the driver
    // the opposite of what the control does.
    expect(SCREEN_CODE).not.toMatch(/confirmDestructiveAction\(\{[^}]*NO_DAMAGE/);
  });

  it('leaves the condition route ESCAPABLE — the gate is soft on purpose', () => {
    // A comment forbidding a change is not a guard. This reads the route's own
    // options block: Done refuses until the condition is stated, and one of the
    // states with no remedy on that screen is missing photos — whose remedy is
    // the camera, which is BEHIND the back button. Sealing the exit converts a
    // prompt into a trap on a phone that may be in a customer's hand (C-26).
    // The gate that protects the record is `canFinish`, which refuses the
    // SIGNATURE and cannot trap anybody.
    const LAYOUT = code(
      readFileSync(path.join(HERE, '..', 'app', '_layout.tsx'), 'utf8')
    );
    const start = LAYOUT.indexOf("name=\"inspection/[id]/condition\"");
    expect(start).toBeGreaterThan(-1);
    const options = LAYOUT.slice(start, LAYOUT.indexOf('/>', start));
    expect(options).toContain("orientation: 'portrait_up'");
    expect(options).not.toContain('gestureEnabled: false');
    expect(options).not.toContain('headerBackVisible: false');
    // The fullScreenModal route further down DOES seal both, so this is not a
    // rule the file cannot express — it is a rule this route deliberately opts
    // out of, and the assertion has to be able to tell the two apart.
    expect(LAYOUT).toContain('headerBackVisible: false');
  });

  it('feeds the action model the SESSION conditions, not a constant', () => {
    // `conditions` is a required field of `conditionActionModel`, so tsc already
    // forbids dropping it — but `conditions: []` type-checks perfectly and
    // restores the exact defect (§18 item 10, C-39): a chip the driver ticked,
    // invisible to the control that produces the clean claim. Only reading the
    // source can tell a wired input from a satisfied compiler.
    const call = SCREEN_CODE.slice(SCREEN_CODE.indexOf('conditionActionModel('));
    const args = call.slice(0, call.indexOf('});'));
    expect(args).toMatch(/conditions:\s*session\?\.conditions/);
    expect(args).not.toMatch(/conditions:\s*\[\s*\]/);
  });

  it('stacks the footer at a text scale XXXL actually reaches, from the shared token', () => {
    // R3-2. The literal this replaced was `fontScale >= 1.4`, a number no
    // Settings size hits before the ACCESSIBILITY sizes, so XL, XXL and XXXL
    // all kept a row that no longer fitted: `Done` measured 24pt past the
    // right edge at XL and 82pt past it at XXXL on a 402pt screen.
    //
    // Pinned as a PROPERTY, not as the one size that broke (C-62): this
    // footer fits at the DEFAULT text size and at no other, so the threshold
    // must sit above 1.0 and at or below iOS's XL (~1.12), whatever token
    // carries it — and the screen must read that token rather than
    // re-declare a literal beside it.
    expect(LARGE_TEXT_STACK_SCALE).toBeGreaterThan(1);
    expect(LARGE_TEXT_STACK_SCALE).toBeLessThanOrEqual(1.11);
    expect(SCREEN_CODE).toContain('fontScale >= LARGE_TEXT_STACK_SCALE');
    expect(SCREEN_CODE).not.toMatch(/fontScale\s*>=\s*[0-9]/);
  });

  it('leaves the footer row itself alone — the threshold is the whole fix', () => {
    // `flexWrap` and a `flexShrink` status Text were both tried against the
    // Simulator while fixing R3-2 and both changed the DEFAULT render, which
    // was correct before and after (`Done` at x=314.3-385.7, measured on
    // `smoke-0908/driver__condition-marker__light.png` and again on
    // `smoke-0908-r3/R3-2-after-default.png`): wrap put `Done` on a second
    // row, and shrink broke the status into two lines. Pinned so the next
    // reader does not re-add either as an obvious improvement.
    const bar = SCREEN_CODE.slice(
      SCREEN_CODE.indexOf('  actionBar: {'),
      SCREEN_CODE.indexOf('actionBarStacked:')
    );
    expect(bar).toContain('flexDirection');
    expect(bar).not.toContain('flexWrap');
    expect(bar).not.toContain('flexShrink');
  });

  it('keeps the one-line footer inside its own 16pt gutter', () => {
    // R3-2 residual, MEASURED at the DEFAULT text size (iPhone 17 Simulator,
    // 2026-09-08, `idb ui describe-all`): with a fixed `gap: 12` the row's
    // three children asked for 122.7 + 12 + 161.7 + 12 + 73.3 = 381.7pt of a
    // 370pt content box, so the row overflowed its own padding and `Done`
    // painted at x=324.3-397.7 — 4.3pt from the screen edge instead of 16.
    // `space-between` separates the children out of the SLACK, so the fixed
    // gap is what has to go; the stacked variant keeps it, because a column
    // has no slack to distribute.
    //
    // Byte-checked against the pre-wave build first: `FieldAction`'s
    // `action`/`actionText` styles and `mobileTypography.body`/`label` are
    // identical at 5d9819ae and at origin/main, so nothing in the slop wave
    // widened this row — it never fitted its gutter.
    const bar = SCREEN_CODE.slice(
      SCREEN_CODE.indexOf('  actionBar: {'),
      SCREEN_CODE.indexOf('actionBarStacked:')
    );
    expect(bar).toContain("justifyContent: 'space-between'");
    expect(bar).not.toMatch(/\n\s*(column)?gap:/i);
    const stacked = SCREEN_CODE.slice(SCREEN_CODE.indexOf('actionBarStacked:'));
    expect(stacked.slice(0, stacked.indexOf('\n'))).toMatch(/gap: 12/);
  });

  it('reads the eight-angle answer from the shared capture engine', () => {
    // The same predicate the server enforces at signing, and the same one the
    // inspection screen uses. A second local definition of "fully captured"
    // would offer the clean claim on a car with three photos.
    expect(SCREEN_CODE).toContain('canProceedToSign(captureStateForSession(session))');
  });
});
