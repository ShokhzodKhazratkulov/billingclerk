/**
 * The sixteen vehicle-outline images, as static Metro requires.
 *
 * Lifted out of `inspection-camera-guide.tsx` so the condition diagram and the
 * camera guide share ONE table. Two tables would drift, and a drifted outline is
 * a mark drawn on the wrong panel of a signed document.
 *
 * These must stay STATIC import specifiers. Metro resolves asset requires at
 * bundle time; a computed path yields a module the bundle does not contain, and
 * the failure appears only in a release build as a missing image — which is the
 * `inspection-frame-assets` invariant this repo already guards.
 *
 * Only four views ship per body type. "right" is the LEFT artwork mirrored,
 * matching the web renderer's scale(-1,1) on the <image> element alone.
 */
import type { FrameViewValue } from '@billingclerk/shared/inspection-shared';
import type { FrameBodyType } from '@billingclerk/shared/vehicle-frames-paths';

import pickupFront from '../../../assets/inspection-frames/pickup-front.png';
import pickupLeft from '../../../assets/inspection-frames/pickup-left.png';
import pickupRear from '../../../assets/inspection-frames/pickup-rear.png';
import pickupTop from '../../../assets/inspection-frames/pickup-top.png';
import sedanFront from '../../../assets/inspection-frames/sedan-front.png';
import sedanLeft from '../../../assets/inspection-frames/sedan-left.png';
import sedanRear from '../../../assets/inspection-frames/sedan-rear.png';
import sedanTop from '../../../assets/inspection-frames/sedan-top.png';
import suvFront from '../../../assets/inspection-frames/suv-front.png';
import suvLeft from '../../../assets/inspection-frames/suv-left.png';
import suvRear from '../../../assets/inspection-frames/suv-rear.png';
import suvTop from '../../../assets/inspection-frames/suv-top.png';
import vanFront from '../../../assets/inspection-frames/van-front.png';
import vanLeft from '../../../assets/inspection-frames/van-left.png';
import vanRear from '../../../assets/inspection-frames/van-rear.png';
import vanTop from '../../../assets/inspection-frames/van-top.png';

/** "right" is the LEFT artwork mirrored — only one side ships per body type. */
export type AuthoredFrameView = Exclude<FrameViewValue, 'right'>;

export const FRAME_ASSETS: Record<
  FrameBodyType,
  Record<AuthoredFrameView, number>
> = {
  sedan: {
    front: sedanFront,
    left: sedanLeft,
    rear: sedanRear,
    top: sedanTop,
  },
  suv: { front: suvFront, left: suvLeft, rear: suvRear, top: suvTop },
  pickup: {
    front: pickupFront,
    left: pickupLeft,
    rear: pickupRear,
    top: pickupTop,
  },
  van: { front: vanFront, left: vanLeft, rear: vanRear, top: vanTop },
};
