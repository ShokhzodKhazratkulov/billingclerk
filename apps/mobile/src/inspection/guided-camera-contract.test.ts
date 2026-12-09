import { describe, expect, it } from 'vitest';
import {
  FRAME_VIEW_LIST,
  PHOTO_ANGLES,
} from '@billingclerk/shared/inspection-shared';
import {
  cameraFrameView,
  captureInstruction,
  coveredPhotoAngles,
  initialGuidedAngle,
  isPhotoAngle,
  nextRequiredAngleAfter,
} from './guided-camera-contract';

describe('guided inspection camera contract', () => {
  it('accepts only server-recognized evidence slots', () => {
    expect(isPhotoAngle('top')).toBe(true);
    expect(isPhotoAngle('front-right')).toBe(false);
    expect(isPhotoAngle(null)).toBe(false);
  });

  it('deduplicates evidence while preserving the required capture order', () => {
    expect(
      coveredPhotoAngles(['rear', 'front', 'rear', null, 'not-a-slot'])
    ).toEqual(['front', 'rear']);
  });

  it('respects an explicitly selected retake angle', () => {
    expect(initialGuidedAngle('rear', ['rear'])).toBe('rear');
  });

  it('starts on the first missing slot when no valid angle was requested', () => {
    expect(initialGuidedAngle(undefined, ['odometer', 'left'])).toBe('front');
  });

  it('advances through the rail and wraps to earlier gaps', () => {
    expect(
      nextRequiredAngleAfter('rear', [
        'rear',
        'top',
        'keys',
        'vin',
        'odometer',
        'left',
      ])
    ).toBe('front');
  });

  it('reports completion only after all eight required slots are covered', () => {
    expect(nextRequiredAngleAfter('vin', PHOTO_ANGLES)).toBeNull();
    expect(captureInstruction('odometer')).toContain('digit');
  });

  it('uses authored PNG views only for vehicle-frame evidence', () => {
    expect(PHOTO_ANGLES.map(cameraFrameView)).toEqual([
      null,
      'left',
      'front',
      'right',
      'rear',
      'top',
      null,
      null,
    ]);
  });

  it('returns members of the SHARED frame-view list, not a local fork', () => {
    // A hand-written local union here drifted out of member order from
    // FRAME_VIEW_LIST with no `satisfies` link and no test. The frame a photo
    // is captured against is the same frame the BOL draws the marker on.
    for (const angle of PHOTO_ANGLES) {
      const view = cameraFrameView(angle);
      if (view === null) continue;
      expect(FRAME_VIEW_LIST).toContain(view);
    }
  });
});
