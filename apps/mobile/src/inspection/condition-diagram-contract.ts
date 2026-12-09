/**
 * The whole-vehicle condition diagram — the pure half.
 *
 * `apps/mobile/vitest.config.ts` matches `src/**` in a `node` environment with no
 * React renderer, so a `.tsx` file in this package is permanently untestable.
 * That is not a style observation: it is how PR 355 shipped a coordinate-drift
 * defect with a fully green suite. Everything the diagram DECIDES therefore
 * lives here and is tested directly; the component is left with rendering.
 *
 * Reuses `condition-sheet-contract.ts` rather than restating it. `outlineRect`
 * and `normalizeTap` were never wrong — only their caller was, which shared one
 * container size across views of different aspect ratios.
 */
import {
  FRAME_VIEWS,
  clampNorm,
} from '@billingclerk/shared/inspection-body-area';
import {
  conditionsForbidCleanClaim,
  type FrameViewValue,
} from '@billingclerk/shared/inspection-shared';
import { cleanClaimBlockedByConditions } from './options';
import {
  FRAME_ART,
  type FrameArtView,
  type FrameBodyType,
} from '@billingclerk/shared/vehicle-frames-paths';
import { artViewFor, type Rect } from './condition-sheet-contract';
import { angleForFrameView } from './guided-camera-contract';

export interface ConditionPanel {
  view: FrameViewValue;
  /** The driver-facing name, from FRAME_VIEWS — "Driver side", "Passenger side". */
  label: string;
  /** The art file backing this view. "right" renders the LEFT art, mirrored. */
  artView: FrameArtView;
  /**
   * The panel's own aspect ratio, w/h.
   *
   * THE DECISIVE LAYOUT RULE. Give each panel `aspectRatio: ratio` and the
   * container ratio equals the art ratio, so both branches of `outlineRect`
   * converge on `{x:0, y:0, width, height}` and the letterbox margin is zero BY
   * CONSTRUCTION. Tap space and marker space become identical. The code still
   * routes through `outlineRect` and positions markers from the same returned
   * rect, so a future layout that diverges is still correct — this makes the
   * common case exact rather than merely close.
   */
  ratio: number;
  /** Only the passenger side is drawn mirrored, and only its <Image> is. */
  mirrored: boolean;
}

/**
 * The five panels, in FRAME_VIEWS display order.
 *
 * Order comes from FRAME_VIEWS rather than a local literal so the diagram, the
 * BOL's frame section and the TMA cannot drift into different orders — the same
 * reason FRAME_VIEWS lives beside the coordinate contract.
 */
export function conditionPanels(bodyType: FrameBodyType): ConditionPanel[] {
  return FRAME_VIEWS.map(({ value, label }) => {
    const artView = artViewFor(value);
    const art = FRAME_ART[bodyType][artView];
    return {
      view: value,
      label,
      artView,
      ratio: art.w / art.h,
      mirrored: value === 'right',
    };
  });
}

/**
 * Where a stored mark draws, in points, inside the rect the tap was normalized
 * against.
 *
 * Absolute points from THAT rect — never a percentage of the outer box. PR 355
 * normalized against `outlineRect` and then drew at `left: ${x * 100}%` of a
 * fixed-height container, so every mark shifted by the letterbox margin on a
 * document a driver had signed.
 *
 * `clampNorm` is imported from the shared module, not reimplemented: it is
 * literally the function the printed BOL renders through, and a second copy of
 * those bounds would silently move a mark between the phone and the paper.
 */
export function markerOffset(
  rect: Rect,
  x: number,
  y: number
): { left: number; top: number } {
  return {
    left: rect.x + clampNorm(x) * rect.width,
    top: rect.y + clampNorm(y) * rect.height,
  };
}

export interface PlaceableMark {
  id: string;
  view: FrameViewValue | null;
  x: number | null;
  y: number | null;
}

/**
 * The mark under a tap, or null to create a new one.
 *
 * The radius SCALES with the panel. A fixed 22pt is about 18% of a 123pt sedan
 * side panel and would swallow adjacent hail dents — a hail-damaged hood has to
 * be able to take twelve marks. The floor keeps it tappable on the roof view.
 *
 * Marks with a null coordinate (the VoiceOver path, and legacy odometer/keys/VIN
 * marks) can never match: they are not placed anywhere, and they are reachable
 * from the list below the panels instead.
 */
export function markAtPoint(
  marks: readonly PlaceableMark[],
  view: FrameViewValue,
  rect: Rect,
  point: { x: number; y: number },
  radiusPt = Math.max(10, Math.min(22, rect.height * 0.1))
): string | null {
  let closestId: string | null = null;
  let closestDistance = Number.POSITIVE_INFINITY;
  for (const mark of marks) {
    if (mark.view !== view || mark.x === null || mark.y === null) continue;
    const offset = markerOffset(rect, mark.x, mark.y);
    const dx = offset.left - point.x;
    const dy = offset.top - point.y;
    const distance = Math.sqrt(dx * dx + dy * dy);
    // Ties broken by iteration order, which is the phase's damage list order —
    // the same order the numbering and the BOL use, so "the mark you tapped" is
    // the one whose number the driver can see.
    if (distance <= radiusPt && distance < closestDistance) {
      closestDistance = distance;
      closestId = mark.id;
    }
  }
  return closestId;
}

/**
 * The context photo a mark on this panel hangs off, or null.
 *
 * The anchor can no longer be "the angle the driver is standing at" — the
 * diagram is a standalone surface and the driver is standing wherever they
 * like. It is derived from the PANEL instead, through the same bijection the
 * close-up push uses.
 *
 * It must never return a photo that already carries a `conditionMarkId`: that
 * photo is itself a close-up, and anchoring to it makes the dependency chain
 * cyclic — the mark waits on a photo that is waiting on the mark, and both
 * commands sit ineligible forever (`condition-repository.ts:107-112` refuses it
 * at the boundary, which is a dead end the driver cannot clear).
 *
 * `null` is fully supported downstream: `assertAnchorUsable` returns early and
 * `dependencyReady` returns true, so a mark placed before its checklist photo
 * exists is ordinary, not degraded.
 */
export function anchorForView(
  evidence: readonly {
    id: string;
    angle: string | null;
    conditionMarkId: string | null;
  }[],
  view: FrameViewValue
): string | null {
  const angle = angleForFrameView(view);
  const anchor = evidence.find(
    (item) => item.angle === angle && item.conditionMarkId === null
  );
  return anchor?.id ?? null;
}

/**
 * The id of the mark a repository call just wrote, read from the session that
 * call RETURNED.
 *
 * A mark's local id is stable only until its first send attempt. After that,
 * `replaceConditionMark` tombstones the original and mints a replacement — so a
 * UI that caches an id across a mutation hands a stale one to `enqueuePhoto`,
 * which refuses it with `ConditionMarkRejectedError` while the driver is
 * standing at the car. Both branches are covered here: the id survives when the
 * repository kept it, and otherwise the newest live mark IS the replacement,
 * because both branches append it last.
 */
export function resolveSavedMarkId(
  marks: readonly { id: string }[],
  previousId: string | null
): string | null {
  if (previousId && marks.some((mark) => mark.id === previousId)) {
    return previousId;
  }
  return marks.length > 0 ? marks[marks.length - 1].id : null;
}

/**
 * May the driver leave the condition surface?
 *
 * The owner's question was "how do you know if it is a clean car or not, if the
 * driver ignores it and passes by without marking the damages — who is gonna pay
 * for claims?" Today a genuinely clean vehicle and a vehicle nobody looked at
 * produce byte-identical records. This is the predicate that separates them.
 */
export function conditionExitSatisfied(input: {
  liveMarks: number;
  noDamageAt: string | null;
  /** Ticked capture-step chips — the third way of stating the condition. */
  conditions: readonly string[];
}): boolean {
  return (
    input.liveMarks > 0 ||
    input.noDamageAt !== null ||
    // A ticked chip IS a statement about the vehicle (owner ruling, §18 item
    // 10): it says the driver could not see all of it, which is precisely what
    // silence does not say. It satisfies the exit WITHOUT satisfying the clean
    // claim — `canAttestNoDamage` still refuses it — so the driver who was
    // honest about the dark is not forced to choose between retracting the chip
    // and inventing a mark.
    conditionsForbidCleanClaim(input.conditions)
  );
}

/**
 * May the driver make the clean claim?
 *
 * A claim about a completed walk-around cannot be made before the walk-around
 * exists, so all eight required angles must be present — the same predicate the
 * server enforces at signing. That is what makes the printed verb "inspected"
 * true rather than a proxy for a tap.
 *
 * `conditions` is the third dimension and it was missing until §18 item 10. The
 * driver ticks Dark / Rain / Snow / Dirty vehicle on the capture step to say "I
 * could not see the whole car". Every layer then ignored it: the predicate did
 * not read it, the durable write did not read it, and the server did not read
 * it — so "the paint was under snow" and "the paint is undamaged" printed
 * together on one signed bill of lading, and the second sentence is the one an
 * adjuster relies on. A stated visibility limitation makes the clean claim
 * unavailable; it does not make the inspection unavailable. Marking what WAS
 * seen stays open, which is what keeps the refusal satisfiable (C-26).
 *
 * `conditions` is REQUIRED, not optional. An optional field here would let any
 * caller keep today's behaviour by simply not passing it — which is precisely
 * how this defect survived three layers — so tsc is made to name every caller.
 *
 * Marks themselves are unrestricted: an exception is recordable the moment it is
 * seen, whatever else is still missing.
 */
export function canAttestNoDamage(input: {
  allRequiredAnglesCovered: boolean;
  liveMarks: number;
  conditions: readonly string[];
}): boolean {
  return (
    input.allRequiredAnglesCovered &&
    input.liveMarks === 0 &&
    !conditionsForbidCleanClaim(input.conditions)
  );
}

/**
 * Everything the diagram's action bar decides, in one pure answer.
 *
 * The screen is a `.tsx` and this package has no React renderer, so a rule left
 * inside the component is untestable by construction — that is how PR 355
 * shipped a coordinate-drift defect with a fully green suite. The component maps
 * over this and has no other source for any of it.
 */
export interface ConditionActionModel {
  /** Enables the "No damage found" control. */
  canAttest: boolean;
  /** Why it is disabled, in the driver's words, or null when it is enabled. */
  attestBlockedReason: string | null;
  /** Already reported clean — the control reports state instead of offering it. */
  attested: boolean;
  /** May the driver leave with the condition stated? */
  exitSatisfied: boolean;
  /** What the driver still owes before leaving, or null. */
  exitRefusal: string | null;
}

/**
 * The modal confirmation for "No damage found" (OWNER RULING 3, 2026-08-16).
 *
 * The owner overruled the recommendation of no dialog: the attestation is a
 * deliberate SECOND ACT because it is what goes on a legal document. The words
 * live here, with the rule, so the screen decides nothing — and so the copy is
 * asserted by a node test rather than by reading a component nobody can render.
 */
export const NO_DAMAGE_CONFIRMATION = {
  title: 'Report no damage on this vehicle?',
  message:
    'This is recorded with your signature and printed on the bill of lading for this vehicle. Only report no damage if you have looked at every panel.',
  confirmLabel: 'Report no damage',
} as const;

export function conditionActionModel(input: {
  allRequiredAnglesCovered: boolean;
  liveMarks: number;
  noDamageAt: string | null;
  /** This phase's ticked capture-step chips — Dark / Rain / Snow / Dirty. */
  conditions: readonly string[];
}): ConditionActionModel {
  const attested = input.noDamageAt !== null;
  const blockedByConditions = conditionsForbidCleanClaim(input.conditions);
  const canAttest =
    !attested &&
    canAttestNoDamage({
      allRequiredAnglesCovered: input.allRequiredAnglesCovered,
      liveMarks: input.liveMarks,
      conditions: input.conditions,
    });
  // Ordered by how PERMANENT the blocker is, not by how the input struct reads.
  // Missing photos clears itself as the driver keeps working; a ticked chip
  // never clears on its own, so naming it first is what stops a driver
  // completing the walk-around and only then learning the claim was never
  // available. Marks stay first because they already state the condition —
  // there is nothing left for the driver to decide.
  const attestBlockedReason = attested
    ? null
    : input.liveMarks > 0
      ? 'This vehicle has condition marks recorded, so its condition is already stated.'
      : blockedByConditions
        ? cleanClaimBlockedByConditions(input.conditions)
        : !input.allRequiredAnglesCovered
          ? 'Capture every required photo before reporting no damage.'
          : null;
  const exitSatisfied = conditionExitSatisfied({
    liveMarks: input.liveMarks,
    noDamageAt: input.noDamageAt,
    conditions: input.conditions,
  });
  return {
    canAttest,
    attestBlockedReason,
    attested,
    exitSatisfied,
    // The refusal names an action the driver can actually take RIGHT NOW. With
    // photos still missing, "or report no damage" points at a control that is
    // disabled — a refusal whose stated remedy is unavailable teaches drivers
    // that the app's messages are decoration, and it is the C-26 shape in
    // miniature. Marking is always available, so it is named in both branches.
    //
    // There is deliberately NO conditions branch here. Under the owner's ruling
    // a ticked chip already SATISFIES the exit, so `exitSatisfied` is true and
    // this whole expression is null — a branch naming the chips would be dead
    // code that reads like a live rule. The chips still block the clean claim,
    // and that refusal is `attestBlockedReason`'s job, one field up.
    exitRefusal: exitSatisfied
      ? null
      : input.allRequiredAnglesCovered
        ? "Record this vehicle's condition: mark what you found, or report no damage."
        : "Record this vehicle's condition: mark what you found, or capture every required photo and then report no damage.",
  };
}
