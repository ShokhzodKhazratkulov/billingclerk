import {
  PHOTO_ANGLES,
  type FrameViewValue,
  type PhotoAngle,
} from '@billingclerk/shared/inspection-shared';

const CAPTURE_INSTRUCTIONS: Record<PhotoAngle, string> = {
  odometer: 'Fill the camera with the odometer display and keep every digit sharp.',
  left: 'Keep the full driver side visible from bumper to bumper.',
  front: 'Center the grille and keep the whole front edge inside the frame.',
  right: 'Keep the full right side visible from bumper to bumper.',
  rear: 'Center the rear and keep both corners inside the frame.',
  top: 'Show the complete roof and keep its edges visible.',
  keys: 'Show every key in one clear photo.',
  vin: 'Fill the camera with the VIN and keep every character sharp.',
};

export function isPhotoAngle(value: unknown): value is PhotoAngle {
  return typeof value === 'string' && PHOTO_ANGLES.includes(value as PhotoAngle);
}

export function coveredPhotoAngles(
  angles: readonly (string | null | undefined)[]
): PhotoAngle[] {
  const covered = new Set(angles.filter(isPhotoAngle));
  return PHOTO_ANGLES.filter((angle) => covered.has(angle));
}

export function initialGuidedAngle(
  requested: unknown,
  covered: readonly PhotoAngle[]
): PhotoAngle {
  if (isPhotoAngle(requested)) return requested;
  const coveredSet = new Set(covered);
  return PHOTO_ANGLES.find((angle) => !coveredSet.has(angle)) ?? PHOTO_ANGLES[0];
}

export function nextRequiredAngleAfter(
  current: PhotoAngle,
  covered: readonly PhotoAngle[]
): PhotoAngle | null {
  const coveredSet = new Set(covered);
  const currentIndex = PHOTO_ANGLES.indexOf(current);
  for (let offset = 1; offset <= PHOTO_ANGLES.length; offset += 1) {
    const candidate =
      PHOTO_ANGLES[(currentIndex + offset) % PHOTO_ANGLES.length];
    if (!coveredSet.has(candidate)) return candidate;
  }
  return null;
}

export function captureInstruction(angle: PhotoAngle): string {
  return CAPTURE_INSTRUCTIONS[angle];
}

/** The schematic frame a guided angle is captured against, or null for the
 *  three angles that have no vehicle outline (odometer, keys, VIN). Returns the
 *  SHARED FrameViewValue: a hand-written local union here had the same members
 *  in a different order with no `satisfies` link and no test, which is the
 *  second-copy-of-a-shared-contract shape that puts a wrong marker on a BOL. */
export function cameraFrameView(angle: PhotoAngle): FrameViewValue | null {
  switch (angle) {
    case 'left':
    case 'front':
    case 'right':
    case 'rear':
    case 'top':
      return angle;
    case 'odometer':
    case 'keys':
    case 'vin':
      return null;
  }
}

/**
 * The inverse of `cameraFrameView` — which camera angle shoots this panel.
 *
 * Kept in this file, beside its inverse, because the pair is a total bijection
 * on the five frame views and the two halves have to be read together to stay
 * one. The condition diagram uses it to push the driver to the right angle when
 * they ask for a close-up of a mark, and to find that panel's context photo.
 *
 * Total and exhaustive: every FrameViewValue is a PhotoAngle by construction, so
 * tsc — not a runtime check — is what keeps this honest when a view is added.
 */
export function angleForFrameView(view: FrameViewValue): PhotoAngle {
  switch (view) {
    case 'left':
    case 'front':
    case 'right':
    case 'rear':
    case 'top':
      return view;
  }
}
