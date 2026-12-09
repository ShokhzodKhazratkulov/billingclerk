import { describe, expect, it } from 'vitest';
import { FRAME_ART } from '@billingclerk/shared/vehicle-frames-paths';
import {
  FRAME_COORD_MAX,
  FRAME_COORD_MIN,
} from '@billingclerk/shared/inspection-body-area';
import { normalizeTap, outlineRect } from './condition-sheet-contract';
/**
 * The GEOMETRY half of the diagram contract. The predicates the action bar
 * renders — `conditionExitSatisfied`, `canAttestNoDamage`, `conditionActionModel`
 * — live in `condition-action-model.test.ts` (600-LOC ratchet, split by subject).
 */
import {
  anchorForView,
  conditionPanels,
  markAtPoint,
  markerOffset,
  resolveSavedMarkId,
} from './condition-diagram-contract';

describe('condition panels', () => {
  it('offers all five views in the BOL display order, mirroring only the passenger side', () => {
    const panels = conditionPanels('sedan');
    expect(panels.map((panel) => panel.view)).toEqual([
      'left',
      'right',
      'front',
      'rear',
      'top',
    ]);
    expect(panels.map((panel) => panel.label)).toEqual([
      'Driver side',
      'Passenger side',
      'Front',
      'Rear',
      'Top',
    ]);
    expect(panels.filter((panel) => panel.mirrored).map((p) => p.view)).toEqual([
      'right',
    ]);
  });

  it('backs the passenger side with the DRIVER side artwork', () => {
    // Only one side ships per body type. If this ever resolves to a "right"
    // asset the require fails at bundle time, not here.
    const panels = conditionPanels('van');
    const right = panels.find((panel) => panel.view === 'right');
    expect(right?.artView).toBe('left');
    expect(right?.ratio).toBe(FRAME_ART.van.left.w / FRAME_ART.van.left.h);
  });

  it('gives every panel its OWN aspect ratio, which is what removes the letterbox', () => {
    // The PR 355 defect in one assertion: a sedan side panel is 2.91:1 and its
    // front panel 1.35:1. Sharing one container size across them still returns a
    // value inside 0..1 — it does not return null, it records a different panel
    // of the car.
    const panels = conditionPanels('sedan');
    const side = panels.find((p) => p.view === 'left')!;
    const front = panels.find((p) => p.view === 'front')!;
    expect(side.ratio).toBeCloseTo(2.91, 2);
    expect(front.ratio).toBeCloseTo(1.35, 2);
    expect(side.ratio).not.toBeCloseTo(front.ratio, 1);

    // And the rule those ratios exist for: container ratio == art ratio means
    // outlineRect returns the container exactly, so tap space IS marker space.
    for (const panel of panels) {
      const width = 358;
      const rect = outlineRect(
        { width, height: width / panel.ratio },
        FRAME_ART.sedan[panel.artView]
      );
      expect(rect.x).toBeCloseTo(0, 6);
      expect(rect.y).toBeCloseTo(0, 6);
      expect(rect.width).toBeCloseTo(width, 6);
    }
  });
});

describe('coordinate round trip — phone tap to printed marker', () => {
  it('returns a tap to the same point it was taken from', () => {
    // The property that matters on a signed document: normalize a tap, store it,
    // then place it. The mark must land back under the driver's finger.
    const panel = conditionPanels('sedan').find((p) => p.view === 'left')!;
    const container = { width: 358, height: 358 / panel.ratio };
    const art = FRAME_ART.sedan.left;

    for (const point of [
      { x: 100, y: 40 },
      { x: 12, y: 8 },
      { x: 340, y: 110 },
      { x: 179, y: 61 },
    ]) {
      const normalized = normalizeTap(point, container, 'sedan', 'left');
      expect(normalized, `tap ${JSON.stringify(point)}`).not.toBeNull();
      const rect = outlineRect(container, art);
      const placed = markerOffset(rect, normalized!.x, normalized!.y);
      // Tolerance is the clamp, not arithmetic slop: clampNorm pulls a
      // coordinate into [0.02, 0.98] so an edge mark never draws half off the
      // canvas. Inside that band the round trip is exact.
      const clampedX = Math.min(
        Math.max(normalized!.x, FRAME_COORD_MIN),
        FRAME_COORD_MAX
      );
      const clampedY = Math.min(
        Math.max(normalized!.y, FRAME_COORD_MIN),
        FRAME_COORD_MAX
      );
      expect(placed.left).toBeCloseTo(rect.x + clampedX * rect.width, 6);
      expect(placed.top).toBeCloseTo(rect.y + clampedY * rect.height, 6);
    }
  });

  it('places a passenger-side mark in DISPLAYED space, not un-mirrored space', () => {
    // The mirror is applied to the <Image> and nothing else, so a tap near the
    // left edge of what the driver SEES stores a small x and draws near the left
    // edge again. Un-applying the mirror here — or hoisting the transform onto
    // the Pressable, which does it implicitly — puts every passenger-side mark
    // on the wrong end of the car on a legal document.
    const panel = conditionPanels('sedan').find((p) => p.view === 'right')!;
    const container = { width: 358, height: 358 / panel.ratio };
    const nearLeftEdge = { x: 20, y: 50 };

    const normalized = normalizeTap(nearLeftEdge, container, 'sedan', 'right');
    expect(normalized).not.toBeNull();
    expect(normalized!.x).toBeLessThan(0.5);

    const rect = outlineRect(container, FRAME_ART.sedan.left);
    expect(markerOffset(rect, normalized!.x, normalized!.y).left).toBeLessThan(
      container.width / 2
    );
  });

  it('ignores a tap on the letterbox instead of snapping it onto the car', () => {
    // Only reachable when a container diverges from the art ratio, which the
    // panel layout prevents — but the contract still has to refuse rather than
    // invent a coordinate.
    const tall = { width: 358, height: 700 };
    expect(normalizeTap({ x: 179, y: 10 }, tall, 'sedan', 'left')).toBeNull();
    expect(normalizeTap({ x: 179, y: 350 }, tall, 'sedan', 'left')).not.toBeNull();
  });
});

describe('tapping an existing mark', () => {
  const panel = conditionPanels('sedan').find((p) => p.view === 'left')!;
  const container = { width: 358, height: 358 / panel.ratio };
  const rect = outlineRect(container, FRAME_ART.sedan.left);

  /** Where a stored mark sits, as a TAP point. markerOffset speaks
   *  {left, top} (a style object); a tap speaks {x, y}. Converting here rather
   *  than at each call site is what keeps the two spaces from being confused —
   *  they are both "points on the panel" and both pairs of numbers. */
  const tapAt = (x: number, y: number) => {
    const offset = markerOffset(rect, x, y);
    return { x: offset.left, y: offset.top };
  };

  it('finds a mark under the finger and returns null on empty art', () => {
    const marks = [{ id: 'mark-1', view: 'left' as const, x: 0.5, y: 0.5 }];
    const at = tapAt(0.5, 0.5);
    expect(markAtPoint(marks, 'left', rect, at)).toBe('mark-1');
    expect(
      markAtPoint(marks, 'left', rect, { x: at.x + 60, y: at.y + 60 })
    ).toBeNull();
  });

  it('never returns a mark from another panel', () => {
    // Same normalized coordinate, different view. Returning it would open the
    // editor for a mark the driver cannot see.
    const marks = [{ id: 'mark-1', view: 'front' as const, x: 0.5, y: 0.5 }];
    expect(markAtPoint(marks, 'left', rect, tapAt(0.5, 0.5))).toBeNull();
  });

  it('never returns a mark that has no coordinate', () => {
    // The VoiceOver path and legacy odometer/keys/VIN marks store view/x/y as
    // null. They live in the list below the panels, not on the art.
    const marks = [{ id: 'mark-1', view: null, x: null, y: null }];
    expect(markAtPoint(marks, 'left', rect, { x: 10, y: 10 })).toBeNull();
  });

  it('picks the CLOSEST mark, so adjacent hail dents stay separable', () => {
    const marks = [
      { id: 'far', view: 'left' as const, x: 0.5, y: 0.5 },
      { id: 'near', view: 'left' as const, x: 0.52, y: 0.5 },
    ];
    expect(markAtPoint(marks, 'left', rect, tapAt(0.52, 0.5))).toBe('near');
  });

  it('scales its radius to the panel instead of swallowing neighbours', () => {
    // A fixed 22pt is ~18% of a short side panel. The radius is 10% of panel
    // height, floored at 10pt so the roof stays tappable.
    const shortRect = { x: 0, y: 0, width: 358, height: 123 };
    const tallRect = { x: 0, y: 0, width: 358, height: 400 };
    const marks = [{ id: 'mark-1', view: 'left' as const, x: 0.5, y: 0.5 }];

    // 20pt away: outside the short panel's ~12.3pt radius, inside the tall
    // panel's 22pt cap.
    const shortAt = markerOffset(shortRect, 0.5, 0.5);
    expect(
      markAtPoint(marks, 'left', shortRect, {
        x: shortAt.left + 20,
        y: shortAt.top,
      })
    ).toBeNull();

    const tallAt = markerOffset(tallRect, 0.5, 0.5);
    expect(
      markAtPoint(marks, 'left', tallRect, { x: tallAt.left + 20, y: tallAt.top })
    ).toBe('mark-1');
  });
});

describe('the anchor photo, derived from the panel', () => {
  const evidence = [
    { id: 'photo-front', angle: 'front', conditionMarkId: null },
    { id: 'photo-left', angle: 'left', conditionMarkId: null },
    { id: 'closeup-left', angle: 'left', conditionMarkId: 'mark-1' },
  ];

  it('takes the checklist photo for the panel, through the same bijection', () => {
    expect(anchorForView(evidence, 'left')).toBe('photo-left');
    expect(anchorForView(evidence, 'front')).toBe('photo-front');
    // The passenger side is shot at its OWN angle even though it borrows the
    // driver side's artwork — the mirror is a drawing decision, not a
    // photographic one.
    expect(anchorForView(evidence, 'right')).toBeNull();
  });

  it('never anchors to a close-up, which would make the chain cyclic', () => {
    // A mark anchored to a photo that is itself waiting on a mark leaves BOTH
    // commands ineligible forever, and `upload-evidence` is inside the
    // uploadsDone barrier — so the inspection could never be signed.
    expect(anchorForView([evidence[2]], 'left')).toBeNull();
  });

  it('returns null before the walk-around reaches that panel', () => {
    // Fully supported downstream: assertAnchorUsable returns early and
    // dependencyReady is true. A mark placed first is ordinary, not degraded.
    expect(anchorForView([], 'top')).toBeNull();
  });
});

describe('the id a repository call just wrote', () => {
  it('keeps the id when the repository kept it', () => {
    // The neverSent edit branch: nothing left the device, so the mark is
    // re-minted in place and every close-up already pointing at it stays valid.
    expect(
      resolveSavedMarkId([{ id: 'mark-1' }, { id: 'mark-2' }], 'mark-1')
    ).toBe('mark-1');
  });

  it('follows the replacement when a SENT mark was superseded', () => {
    // The sent branch tombstones the original and appends a fresh mark. Caching
    // the pre-edit id here is what reaches `enqueuePhoto` as a mark that is no
    // longer there — a dead end with the driver standing at the car.
    expect(
      resolveSavedMarkId([{ id: 'mark-2' }, { id: 'mark-3' }], 'mark-1')
    ).toBe('mark-3');
  });

  it('takes the newest mark when there was no previous id', () => {
    expect(resolveSavedMarkId([{ id: 'mark-1' }, { id: 'mark-2' }], null)).toBe(
      'mark-2'
    );
  });

  it('has nothing to hand the camera when every mark is gone', () => {
    expect(resolveSavedMarkId([], 'mark-1')).toBeNull();
  });
});
