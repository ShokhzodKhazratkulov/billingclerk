/**
 * Driver condition capture (§7) — the frame-view display list, the normalized
 * coordinate clamp, and the tap → body-area label mapping.
 *
 * ZERO SERVER IMPORTS (defect class C-8). It is imported by the server-rendered
 * BOL document, by a "use client" capture page, AND at runtime by React Native
 * through Metro. Consts, types and pure functions only — never db/with-org/
 * storage/qbo or anything that transitively pulls a Node builtin.
 *
 * IMPORT SPECIFIER DIFFERS BY SIDE and is not interchangeable:
 *   web    → "@/lib/inspection-body-area"                  (tsconfig "@/*" → ./src/*)
 *   mobile → "@billingclerk/shared/inspection-body-area"   (metro.config.js + apps/mobile/tsconfig)
 * The "@billingclerk/shared/" alias does not exist on the web side (root
 * tsconfig declares only "@/*"), and "@/" resolves to MOBILE source under the
 * mobile config — the cod-outcome.ts / mobile/capabilities.ts precedent.
 *
 * Only relative imports are legal HERE: metro.config.js resolves a relative
 * specifier only when the importer already lives under <root>/src/lib.
 *
 * Lives beside inspection-shared.ts rather than inside it so the band tables
 * get their own test file and neither module drifts toward the ~600 LOC ceiling.
 */
import type { DamageCode, FrameViewValue } from "./inspection-shared";

/** The 5 schematic views a BOL/TMA frame section renders, in display order.
 *  inspection-shared.ts owns the value list (FRAME_VIEW_LIST) so validation.ts's
 *  zod schema and every renderer share one source; this is the display pairing.
 *  Kept here — not in vehicle-frames.tsx — because vehicle-frames.tsx is
 *  unreachable from React Native (DOM <svg>, "@/lib/..." specifiers Metro does
 *  not map) and the driver's camera needs the same list. */
export const FRAME_VIEWS: readonly { value: FrameViewValue; label: string }[] = [
  { value: "left", label: "Driver side" },
  { value: "right", label: "Passenger side" },
  { value: "front", label: "Front" },
  { value: "rear", label: "Rear" },
  { value: "top", label: "Top" },
];

/** Marker coordinates are stored normalized 0..1 in frame-viewBox space but are
 *  CLAMPED into [0.02, 0.98] at every render, so a marker tapped at the extreme
 *  edge never draws half off-canvas. The numeric half of the view/x/y contract
 *  lives here with FRAME_VIEWS: mobile writes the coordinate and the web BOL
 *  draws it, and a second unlinked copy of the bounds would silently move a
 *  mark on a legal document. */
export const FRAME_COORD_MIN = 0.02;
export const FRAME_COORD_MAX = 0.98;

/** Clamp a normalized marker coordinate into the safe placeable range. Total:
 *  a non-finite input yields the center rather than throwing. */
export function clampNorm(n: number): number {
  if (!Number.isFinite(n)) return 0.5;
  return Math.min(FRAME_COORD_MAX, Math.max(FRAME_COORD_MIN, n));
}

/**
 * The damage codes the condition sheet offers without expanding "More types".
 * The full legend is DAMAGE_CODES (19). Product default per spec §7 step 4;
 * "Crack/Broken" in the spec is two server codes and CR is the common one, so
 * BR stays one tap away in More types rather than displacing CR.
 */
export const CONDITION_COMMON_CODES: readonly DamageCode[] = [
  "S",
  "D",
  "PC",
  "SC",
  "CR",
  "O",
];

/**
 * MIRRORING — the repo's convention, and getting it backwards re-draws every
 * passenger-side marker at the wrong end of the car on the printed BOL.
 *
 * Only the artwork is mirrored for the "right" view: in vehicle-frames.tsx the
 * scale(-1,1) group wraps the <image> alone, while markers and the tap-catcher
 * render outside it, and DamageMarker draws cx = clampNorm(x) * width with no
 * flip. Mobile mirrors identically (inspection-camera-guide.tsx renders the
 * LEFT art with scaleX: -1 for "right").
 *
 * Therefore x is ALWAYS the fraction from the left edge of what the person
 * looking at that view sees. On "left" the nose is at x≈0; on "right" the nose
 * is at x≈1. Capture x in displayed space and un-mirror only in here.
 *
 * Ground truth for the artwork orientation, measured from the asset itself:
 * public/frames/sedan-left.png is 880×302 with the nose at x≈0.
 */

/** Longitudinal band edges for the side views, in nose→tail order. */
const SIDE_BANDS = [0.12, 0.32, 0.58, 0.8] as const;
/** Below this y a side-view tap is glass/upper body rather than lower body. */
const SIDE_UPPER_Y = 0.38;
/** Lateral thirds for the front/rear views. */
const LATERAL_LEFT = 1 / 3;
const LATERAL_RIGHT = 2 / 3;
/** Vertical bands for the front/rear views. */
const FACE_GLASS_Y = 0.34;
const FACE_MID_Y = 0.7;
/** Longitudinal bands for the top view. */
const TOP_HOOD_X = 0.3;
const TOP_ROOF_X = 0.72;

function sideBandLabel(t: number, y: number): string {
  const [frontBumper, frontFender, frontDoor, rearPanel] = SIDE_BANDS;
  if (y < SIDE_UPPER_Y) {
    if (t < frontFender) return "hood";
    if (t < frontDoor) return "front window";
    if (t < rearPanel) return "rear window";
    return "rear glass";
  }
  if (t < frontBumper) return "front bumper";
  if (t < frontFender) return "front fender";
  if (t < frontDoor) return "front door";
  if (t < rearPanel) return "rear panel";
  return "rear bumper";
}

function faceBandLabel(view: "front" | "rear", y: number): string {
  if (view === "front") {
    if (y < FACE_GLASS_Y) return "Windshield";
    if (y < FACE_MID_Y) return "Grille";
    return "Front bumper";
  }
  if (y < FACE_GLASS_Y) return "Rear window";
  if (y < FACE_MID_Y) return "Tailgate";
  return "Rear bumper";
}

function lateralWord(lateral: number): string {
  if (lateral < LATERAL_LEFT) return "left";
  if (lateral < LATERAL_RIGHT) return "center";
  return "right";
}

/**
 * A coarse, human-readable body area for a tap on a vehicle frame — "Left front
 * door", "Front bumper, left", "Roof". Returned as the DEFAULT for the free-text
 * `area` column; the driver can always overwrite it in the sheet.
 *
 * Null in ⇒ null out. view/x/y travel as a complete trio or not at all
 * (validation.ts's all-three-or-none refine), and an angle with no frame —
 * odometer, keys, VIN — must produce no fabricated panel name.
 *
 * The bands are deliberately coarse and body-type agnostic. FRAME_ART dims
 * differ materially between body types (sedan-left 880×302 vs van-left 880×392)
 * and a pickup has no rear door where a sedan does — hence "rear panel", true of
 * a rear door, a bed side and a cargo panel alike. Coarse-and-true beats
 * precise-and-wrong on a legal document.
 *
 * Bands are evaluated against the CLAMPED coordinate, so the label always
 * describes the point the BOL actually draws.
 */
export function bodyAreaLabel(
  view: FrameViewValue | null,
  x: number | null,
  y: number | null
): string | null {
  if (view === null || x === null || y === null) return null;
  const cx = clampNorm(x);
  const cy = clampNorm(y);

  if (view === "left" || view === "right") {
    // Un-mirror here and only here: t is longitudinal with the nose at 0.
    const t = view === "right" ? 1 - cx : cx;
    const side = view === "right" ? "Right" : "Left";
    return `${side} ${sideBandLabel(t, cy)}`;
  }

  if (view === "front" || view === "rear") {
    // Looking at the FRONT of a vehicle, the vehicle's left side is on the
    // viewer's right; the rear view needs no flip.
    const lateral = view === "front" ? 1 - cx : cx;
    return `${faceBandLabel(view, cy)}, ${lateralWord(lateral)}`;
  }

  // Top: longitudinal bands only. The silhouette is laterally symmetric, so
  // which screen edge is the vehicle's left is an unverifiable convention —
  // emitting a side word here would put a possibly-wrong left/right on a legal
  // artifact for no gain.
  if (cx < TOP_HOOD_X) return "Hood";
  if (cx < TOP_ROOF_X) return "Roof";
  return "Rear deck";
}
