import { describe, expect, it } from 'vitest';
import {
  INSPECTION_ZOOM_MAX,
  INSPECTION_ZOOM_STEPS,
  ULTRA_WIDE_LEVEL,
  ULTRA_WIDE_PINCH_ZONE,
  clampInspectionZoom,
  findUltraWideLens,
  inspectionZoomLevel,
  pinchBaseForLevel,
  snapInspectionZoom,
  stepInspectionZoom,
  stepInspectionZoomLevel,
} from './camera-zoom';

describe('inspection camera zoom', () => {
  it('clamps invalid and extreme zoom values to the evidence-safe range', () => {
    expect(clampInspectionZoom(Number.NaN)).toBe(0);
    expect(clampInspectionZoom(-1)).toBe(0);
    expect(clampInspectionZoom(1)).toBe(INSPECTION_ZOOM_MAX);
  });

  it('steps through stable zoom stops without exceeding either boundary', () => {
    expect(stepInspectionZoom(0, 'out')).toBe(0);
    expect(stepInspectionZoom(0, 'in')).toBe(INSPECTION_ZOOM_STEPS[1]);
    expect(stepInspectionZoom(INSPECTION_ZOOM_MAX, 'in')).toBe(
      INSPECTION_ZOOM_MAX
    );
  });

  it('maps continuous pinch values to the nearest visible zoom level', () => {
    expect(inspectionZoomLevel(0.09)).toBe(2);
    expect(inspectionZoomLevel(0.27)).toBe(
      INSPECTION_ZOOM_STEPS.length - 1
    );
  });

  it('steps the level index one stop at a time within bounds', () => {
    expect(stepInspectionZoomLevel(0, 'out')).toBe(0);
    expect(stepInspectionZoomLevel(0, 'in')).toBe(1);
    expect(stepInspectionZoomLevel(3, 'out')).toBe(2);
    expect(
      stepInspectionZoomLevel(INSPECTION_ZOOM_STEPS.length - 1, 'in')
    ).toBe(INSPECTION_ZOOM_STEPS.length - 1);
    expect(stepInspectionZoomLevel(Number.NaN, 'in')).toBe(1);
    expect(stepInspectionZoomLevel(99, 'out')).toBe(
      INSPECTION_ZOOM_STEPS.length - 2
    );
  });

  it('snaps every pinch commit onto the step grid with level and zoom in lockstep', () => {
    // The zoom-out button is disabled off level 0, so a committed pair whose
    // zoom is not exactly the step value re-creates the dead-button defect.
    for (const value of [0, 0.02, 0.09, 0.15, 0.27, 0.5, -1, Number.NaN]) {
      const snapped = snapInspectionZoom(value);
      expect(snapped.zoom).toBe(INSPECTION_ZOOM_STEPS[snapped.level]);
      expect(snapped.level).toBe(inspectionZoomLevel(value));
    }
  });

  it('keeps a light pinch from stranding a zoomed camera at level 0', () => {
    // 0.02 is inside level 0's snap basin: the level must be 0 AND the
    // committed camera zoom must return to 0 — not stay at 0.02.
    expect(snapInspectionZoom(0.02)).toEqual({ level: 0, zoom: 0 });
  });
});

describe('ultra-wide lens step', () => {
  it('finds the ultra-wide lens without matching virtual multi-cameras', () => {
    const iphoneProMax = [
      'Back Camera',
      'Back Dual Camera',
      'Back Dual Wide Camera',
      'Back Telephoto Camera',
      'Back Triple Camera',
      'Back Ultra Wide Camera',
    ];
    // The virtual "Dual Wide"/"Triple" devices re-map every zoom step's
    // videoZoomFactor, so matching them would silently change what each
    // existing step means. Only the physical ultra-wide qualifies.
    expect(findUltraWideLens(iphoneProMax)).toBe('Back Ultra Wide Camera');
    expect(findUltraWideLens(['Back Camera', 'Back Dual Wide Camera'])).toBe(
      null
    );
    expect(findUltraWideLens([])).toBe(null);
    expect(findUltraWideLens(['Back UltraWide Camera'])).toBe(
      'Back UltraWide Camera'
    );
  });

  it('finds the ultra-wide lens on non-English system languages', () => {
    // AVFoundation's localizedName follows the phone's SYSTEM LANGUAGE.
    // These are the exact AVCaptureDeviceNames.strings values from the iOS
    // 26.5 runtime for this fleet's dominant locales — an English-only match
    // silently loses the 0.5x step on every one of them (an Uzbek-language
    // phone falls back to the Russian table).
    const russian = [
      'Задняя камера',
      'Задняя двойная широкоугольная камера',
      'Задняя сверхширокоугольная камера',
    ];
    expect(findUltraWideLens(russian)).toBe(
      'Задняя сверхширокоугольная камера'
    );
    const spanish = [
      'Cámara trasera',
      'Cámara trasera con ultra gran angular',
    ];
    expect(findUltraWideLens(spanish)).toBe(
      'Cámara trasera con ultra gran angular'
    );
    // The Russian DUAL-wide virtual device must NOT match.
    expect(
      findUltraWideLens([
        'Задняя камера',
        'Задняя двойная широкоугольная камера',
      ])
    ).toBe(null);
  });

  it('steps down into ultra-wide only when the lens exists', () => {
    expect(stepInspectionZoomLevel(0, 'out', ULTRA_WIDE_LEVEL)).toBe(
      ULTRA_WIDE_LEVEL
    );
    expect(
      stepInspectionZoomLevel(ULTRA_WIDE_LEVEL, 'out', ULTRA_WIDE_LEVEL)
    ).toBe(ULTRA_WIDE_LEVEL);
    expect(
      stepInspectionZoomLevel(ULTRA_WIDE_LEVEL, 'in', ULTRA_WIDE_LEVEL)
    ).toBe(0);
    // Without the lens the floor stays at the main lens's widest view even
    // if a stale level somehow reads below it.
    expect(stepInspectionZoomLevel(0, 'out')).toBe(0);
    expect(stepInspectionZoomLevel(ULTRA_WIDE_LEVEL, 'in')).toBe(1);
  });

  it('snaps a deep pinch-in to the ultra-wide step, shallow to level 0', () => {
    const deep = -ULTRA_WIDE_PINCH_ZONE;
    const shallow = -ULTRA_WIDE_PINCH_ZONE / 4;
    expect(snapInspectionZoom(deep, ULTRA_WIDE_LEVEL)).toEqual({
      level: ULTRA_WIDE_LEVEL,
      zoom: 0,
    });
    expect(snapInspectionZoom(shallow, ULTRA_WIDE_LEVEL)).toEqual({
      level: 0,
      zoom: 0,
    });
    // Without the lens, the whole negative zone collapses onto level 0 —
    // the camera never selects a lens the device did not report.
    expect(snapInspectionZoom(deep)).toEqual({ level: 0, zoom: 0 });
    expect(snapInspectionZoom(Number.NaN, ULTRA_WIDE_LEVEL)).toEqual({
      level: 0,
      zoom: 0,
    });
  });

  it('keeps the committed pair invariant across the whole extended domain', () => {
    // The camera zoom prop clamps at 0, so every committed level maps to a
    // base the preview can render: negative only for the ultra-wide step.
    for (const value of [-0.056, -0.03, -0.01, 0, 0.09, 0.28, 0.5]) {
      const snapped = snapInspectionZoom(value, ULTRA_WIDE_LEVEL);
      const base = pinchBaseForLevel(snapped.level);
      if (snapped.level === ULTRA_WIDE_LEVEL) {
        expect(snapped.zoom).toBe(0);
        expect(base).toBe(-ULTRA_WIDE_PINCH_ZONE);
      } else {
        expect(snapped.zoom).toBe(INSPECTION_ZOOM_STEPS[snapped.level]);
        expect(base).toBe(snapped.zoom);
      }
    }
    expect(pinchBaseForLevel(99)).toBe(INSPECTION_ZOOM_MAX);
    expect(pinchBaseForLevel(ULTRA_WIDE_LEVEL)).toBe(-ULTRA_WIDE_PINCH_ZONE);
  });
});
