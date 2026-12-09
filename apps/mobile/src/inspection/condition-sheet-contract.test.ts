import { describe, expect, it } from 'vitest';
import {
  INSPECTION_DAMAGE_CAP,
  INSPECTION_PHOTO_CAP,
  DAMAGE_CODE_LIST,
} from '@billingclerk/shared/inspection-shared';
import { bodyAreaLabel } from '@billingclerk/shared/inspection-body-area';
import { FRAME_ART } from '@billingclerk/shared/vehicle-frames-paths';
import {
  artViewFor,
  conditionCodeOptions,
  conditionSheetState,
  normalizeTap,
  outlineRect,
} from './condition-sheet-contract';

describe('outlineRect — the tap space is the vehicle, not the container', () => {
  it('letterboxes a wide outline into a square container', () => {
    // sedan-left is 880×302. In a 300×300 box the art keeps full width and
    // takes bars above and below.
    const rect = outlineRect({ width: 300, height: 300 }, FRAME_ART.sedan.left);
    expect(rect.width).toBe(300);
    expect(rect.height).toBeCloseTo((300 * 302) / 880, 5);
    expect(rect.x).toBe(0);
    expect(rect.y).toBeCloseTo((300 - (300 * 302) / 880) / 2, 5);
  });

  it('pillarboxes a tall outline into a wide container', () => {
    // van-front is 592×636 — portrait art.
    const rect = outlineRect({ width: 600, height: 300 }, FRAME_ART.van.front);
    expect(rect.height).toBe(300);
    expect(rect.width).toBeCloseTo((300 * 592) / 636, 5);
    expect(rect.y).toBe(0);
  });

  it('is empty for a container that has not been measured yet', () => {
    expect(outlineRect({ width: 0, height: 0 }, FRAME_ART.sedan.left)).toEqual({
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    });
  });
});

describe('normalizeTap', () => {
  const container = { width: 300, height: 300 };

  it('maps a tap to normalized outline coordinates', () => {
    const rect = outlineRect(container, FRAME_ART.sedan.left);
    const middle = normalizeTap(
      { x: rect.width / 2, y: rect.y + rect.height / 2 },
      container,
      'sedan',
      'left'
    );
    expect(middle?.x).toBeCloseTo(0.5, 5);
    expect(middle?.y).toBeCloseTo(0.5, 5);
  });

  it('returns null for a tap on the letterbox rather than snapping it to an edge', () => {
    // Snapping would silently record a bumper the driver never touched.
    expect(normalizeTap({ x: 150, y: 2 }, container, 'sedan', 'left')).toBeNull();
    expect(normalizeTap({ x: 150, y: 298 }, container, 'sedan', 'left')).toBeNull();
  });

  it('uses the LEFT artwork for the passenger side and keeps x in displayed space', () => {
    expect(artViewFor('right')).toBe('left');
    const rect = outlineRect(container, FRAME_ART.sedan.left);
    const nearLeftEdge = normalizeTap(
      { x: rect.width * 0.05, y: rect.y + rect.height * 0.6 },
      container,
      'sedan',
      'right'
    );
    expect(nearLeftEdge?.x).toBeCloseTo(0.05, 5);
    // Displayed-space x, un-mirrored only in the label mapper: on the passenger
    // side the left edge of the screen is the TAIL of the car.
    expect(bodyAreaLabel('right', nearLeftEdge!.x, nearLeftEdge!.y)).toBe(
      'Right rear bumper'
    );
  });
});

describe('conditionCodeOptions', () => {
  it('offers the common codes up front and every remaining code behind More types', () => {
    const { common, more } = conditionCodeOptions();
    expect(common.length).toBeGreaterThan(0);
    expect(common.length + more.length).toBe(DAMAGE_CODE_LIST.length);
    expect(common.some((code) => more.includes(code))).toBe(false);
  });
});

describe('conditionSheetState', () => {
  const base = {
    signedAt: null,
    markCount: 0,
    photoCount: 0,
    anchorEvidenceId: 'photo-1',
  };

  it('allows a mark and a close-up on a fresh vehicle', () => {
    expect(conditionSheetState(base)).toMatchObject({
      locked: false,
      canSave: true,
      canAddCloseUp: true,
      refusal: null,
    });
  });

  it('locks everything once the inspection is signed', () => {
    const state = conditionSheetState({ ...base, signedAt: '2026-08-14T12:00:00.000Z' });
    expect(state.locked).toBe(true);
    expect(state.canSave).toBe(false);
    expect(state.canAddCloseUp).toBe(false);
    expect(state.refusal).toContain('signed');
  });

  it('drops only the close-up at the photo cap — the mark still saves', () => {
    // The close-up is optional (§7 step 8). Refusing the whole observation
    // because an optional extra will not fit loses the driver's evidence.
    const state = conditionSheetState({ ...base, photoCount: INSPECTION_PHOTO_CAP });
    expect(state.canAddCloseUp).toBe(false);
    expect(state.canSave).toBe(true);
    expect(state.refusal).toBeNull();
  });

  it('refuses at the mark cap with a message that names the number', () => {
    const state = conditionSheetState({ ...base, markCount: INSPECTION_DAMAGE_CAP });
    expect(state.canSave).toBe(false);
    expect(state.remainingMarks).toBe(0);
    expect(state.refusal).toContain(String(INSPECTION_DAMAGE_CAP));
  });

  it('counts down the remaining marks', () => {
    expect(conditionSheetState({ ...base, markCount: 98 }).remainingMarks).toBe(
      INSPECTION_DAMAGE_CAP - 98
    );
  });
});
