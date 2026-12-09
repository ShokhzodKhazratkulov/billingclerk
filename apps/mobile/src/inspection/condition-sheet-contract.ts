/**
 * Condition sheet (§7) — the pure half.
 *
 * apps/mobile has no React renderer in its test setup, so everything the sheet
 * DECIDES lives here and is tested directly: which photo becomes the anchor,
 * where a tap lands on the vehicle, which codes are offered, and what the caps
 * still allow. The component is left with rendering.
 */
import {
  INSPECTION_DAMAGE_CAP,
  INSPECTION_PHOTO_CAP,
  DAMAGE_CODE_LIST,
  type DamageCode,
  type FrameViewValue,
} from '@billingclerk/shared/inspection-shared';
import { CONDITION_COMMON_CODES } from '@billingclerk/shared/inspection-body-area';
import {
  FRAME_ART,
  type FrameArtView,
  type FrameBodyType,
} from '@billingclerk/shared/vehicle-frames-paths';

export interface Size {
  width: number;
  height: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The art file backing a view — "right" is the LEFT art, mirrored. */
export function artViewFor(view: FrameViewValue): FrameArtView {
  return view === 'right' ? 'left' : view;
}

/**
 * The vehicle outline's rect inside its container, letterboxed to the artwork's
 * aspect ratio.
 *
 * The tap has to be measured against THIS rect, not the container: the stored
 * x/y are documented as normalized within the frame's viewBox, and that is the
 * space the printed BOL draws markers in. Measuring against the container would
 * shift every marker by the letterbox margin — silently, on a legal document.
 */
export function outlineRect(container: Size, art: { w: number; h: number }): Rect {
  if (container.width <= 0 || container.height <= 0 || art.w <= 0 || art.h <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const containerRatio = container.width / container.height;
  const artRatio = art.w / art.h;
  if (artRatio > containerRatio) {
    // Art is wider: full width, bars top and bottom.
    const height = container.width / artRatio;
    return { x: 0, y: (container.height - height) / 2, width: container.width, height };
  }
  const width = container.height * artRatio;
  return { x: (container.width - width) / 2, y: 0, width, height: container.height };
}

/**
 * A tap in CONTAINER coordinates → normalized 0..1 in outline space, or null
 * when it landed on the letterbox rather than on the vehicle.
 *
 * x stays in DISPLAYED space — the fraction from the left edge of what the
 * driver sees. The mirror for the passenger side is un-applied in
 * bodyAreaLabel and nowhere else, matching the web renderer, which mirrors the
 * artwork alone and draws markers unmirrored.
 */
export function normalizeTap(
  point: { x: number; y: number },
  container: Size,
  bodyType: FrameBodyType,
  view: FrameViewValue
): { x: number; y: number } | null {
  const rect = outlineRect(container, FRAME_ART[bodyType][artViewFor(view)]);
  if (rect.width <= 0 || rect.height <= 0) return null;
  const x = (point.x - rect.x) / rect.width;
  const y = (point.y - rect.y) / rect.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { x, y };
}

/** The codes the sheet offers up front, and the rest behind "More types". */
export function conditionCodeOptions(): {
  common: DamageCode[];
  more: DamageCode[];
} {
  const common = [...CONDITION_COMMON_CODES];
  return {
    common,
    more: DAMAGE_CODE_LIST.filter((code) => !common.includes(code)),
  };
}

export interface ConditionSheetInput {
  signedAt: string | null;
  /** Live marks for this vehicle and phase — tombstones excluded. */
  markCount: number;
  /** Photos already captured for this vehicle and phase. */
  photoCount: number;
  /** The context photo for the current angle, if one exists yet. */
  anchorEvidenceId: string | null;
}

export interface ConditionSheetState {
  /** Signed evidence is immutable. The camera hides the entry control and the
   *  sheet renders read-only. */
  locked: boolean;
  canSave: boolean;
  /** A close-up is optional (§7 step 8), so at the photo cap the affordance
   *  drops and the MARK still saves. Refusing the whole observation because an
   *  optional extra will not fit is the wrong trade. */
  canAddCloseUp: boolean;
  remainingMarks: number;
  /** Non-null when the sheet must explain a refusal instead of a control. */
  refusal: string | null;
}

export function conditionSheetState(input: ConditionSheetInput): ConditionSheetState {
  const locked = input.signedAt !== null;
  const remainingMarks = Math.max(0, INSPECTION_DAMAGE_CAP - input.markCount);
  const atMarkCap = remainingMarks === 0;
  return {
    locked,
    canSave: !locked && !atMarkCap,
    canAddCloseUp: !locked && input.photoCount < INSPECTION_PHOTO_CAP,
    remainingMarks,
    refusal: locked
      ? 'This inspection is signed. Its condition report can no longer be changed.'
      : atMarkCap
        ? `This vehicle already has ${INSPECTION_DAMAGE_CAP} condition marks for this phase.`
        : null,
  };
}
