/**
 * Car-frame artwork manifest (S6 — professional diagram set). The hand-drawn
 * SVG path era is over: each body type × view is now a pre-rendered line-art
 * PNG in /public/frames/ (AI-generated blueprint-style sheets, sliced +
 * normalized by tooling; see PR for provenance). This module holds the
 * DIMENSIONS of each asset so the renderer can build a matching viewBox and
 * keep damage-marker coordinates normalized 0..1 — the exact contract the
 * old path data honored, so no stored InspectionDamage row moves.
 *
 * ZERO SERVER IMPORTS (C-8): plain consts, imported by both the "use client"
 * capture section and the server-rendered BOL document.
 *
 * Only LEFT side art exists per body — the renderer mirrors it for the right
 * view (identical to the old single-authored-side approach).
 */

export type FrameBodyType = "sedan" | "suv" | "pickup" | "van";

export interface FrameArtDims {
  w: number;
  h: number;
}

export type FrameArtView = "left" | "front" | "rear" | "top";

/** Intrinsic pixel dimensions of /public/frames/<body>-<view>.png. */
export const FRAME_ART: Record<FrameBodyType, Record<FrameArtView, FrameArtDims>> = {
  sedan: {
    left: { w: 880, h: 302 },
    front: { w: 652, h: 484 },
    rear: { w: 652, h: 484 },
    top: { w: 880, h: 394 },
  },
  suv: {
    left: { w: 880, h: 336 },
    front: { w: 652, h: 516 },
    rear: { w: 652, h: 516 },
    top: { w: 880, h: 394 },
  },
  pickup: {
    left: { w: 880, h: 318 },
    front: { w: 656, h: 528 },
    rear: { w: 664, h: 528 },
    top: { w: 880, h: 381 },
  },
  van: {
    left: { w: 880, h: 392 },
    front: { w: 592, h: 636 },
    rear: { w: 588, h: 640 },
    top: { w: 880, h: 374 },
  },
};

/** Public URL of a view's artwork ("right" resolves to the left asset — the
 *  renderer mirrors it). */
export function frameArtSrc(bodyType: FrameBodyType, view: FrameArtView): string {
  return `/frames/${bodyType}-${view}.png`;
}

/**
 * Map a load's free-text vehicle type to one of the authored silhouettes.
 * Kept with the artwork manifest so web and native capture use the same
 * body-shape decision without either renderer importing the other.
 */
export function frameBodyTypeFor(
  vehicleType: string | null | undefined,
  vehicleInfo?: string | null
): FrameBodyType {
  return recognizeFrameBodyType(vehicleType, vehicleInfo).bodyType;
}

export interface FrameBodyTypeRecognition {
  bodyType: FrameBodyType;
  /**
   * Whether a token actually MATCHED, as opposed to falling back.
   *
   * The distinction is the whole point of this function returning an object.
   * An unrecognized string lands on `sedan` because a silhouette must be drawn,
   * but a caller that cannot tell "this is a sedan" from "we do not know what
   * this is" will print a confident outline for a vehicle nobody identified.
   * A real Ship.Cars bill of lading in this project's evidence draws a 2008
   * Ford F-450 Super Duty dually as a four-door sedan, on the document a claims
   * adjuster reads.
   */
  recognized: boolean;
  /** The token that matched, for the honest caption and for debugging. */
  matched: string | null;
}

/**
 * Tokens that identify a body shape, longest-first within each group so a more
 * specific match wins.
 *
 * Matched on WORD BOUNDARIES, not substrings: `van` inside "Savana" or
 * "Silverado" would otherwise decide the shape, and `ram` appears inside
 * "Rambler". This list is deliberately model-heavy because the field rarely
 * carries a body type at all — the real signal is in `vehicleInfo`, which is
 * free text like "2008 Ford Super Duty F-450 DRW XL".
 */
const BODY_TYPE_TOKENS: ReadonlyArray<readonly [FrameBodyType, readonly string[]]> = [
  // SUV FIRST, preserving the precedence `vehicle-frames.test.ts` already pins:
  // "SUV Truck" is an SUV. Reordering these groups silently changes an answer
  // the repo deliberately fixed.
  [
    "suv",
    [
      "suv", "sport utility", "crossover", "explorer", "tahoe", "suburban",
      "expedition", "pilot", "highlander", "4runner", "grand cherokee",
      "wrangler", "bronco", "escape", "rav4", "cr-v", "crv", "equinox",
      "traverse", "pathfinder", "telluride", "palisade", "atlas", "durango",
      "armada", "sequoia", "yukon", "acadia", "blazer", "edge", "murano",
      "rogue", "sorento", "santa fe", "tucson", "outback", "forester",
    ],
  ],
  [
    "pickup",
    [
      "pickup", "truck", "super duty", "drw", "dually",
      "f-150", "f150", "f-250", "f250", "f-350", "f350", "f-450", "f450",
      "silverado", "sierra", "colorado", "canyon", "ranger", "maverick",
      "tacoma", "tundra", "frontier", "titan", "ridgeline", "gladiator",
      "ram 1500", "ram 2500", "ram 3500", "lightning",
    ],
  ],
  [
    "van",
    [
      "van", "minivan", "cargo", "transit", "sprinter", "promaster",
      "odyssey", "sienna", "pacifica", "caravan", "express", "savana",
      "metris", "carnival",
    ],
  ],
  // LAST, and it must exist even though sedan is also the fallback. Without it
  // an explicit `vehicleType` of "Sedan" matches nothing, the search falls
  // through to `vehicleInfo`, and a model name there overrides the type a
  // dispatcher deliberately set. It also distinguishes a stated sedan from an
  // unidentified vehicle, which is the distinction `recognized` exists for.
  [
    "sedan",
    ["sedan", "coupe", "hatchback", "wagon", "convertible", "saloon"],
  ],
];

/** Word-boundary match, so "van" does not fire inside "Savana". */
function mentions(haystack: string, token: string): boolean {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i").test(haystack);
}

/**
 * Identify the silhouette from whatever the load actually carries.
 *
 * Reads BOTH `vehicleType` and `vehicleInfo`, because `vehicleType` is usually
 * null on real loads while `vehicleInfo` carries the year/make/model the
 * dispatcher typed. The previous version read `vehicleType` alone, which is why
 * an F-450 rendered as a sedan.
 *
 * Unknown strings fall back to `sedan` with `recognized: false`. That fallback
 * is DOCUMENTED rather than silent: the caller is expected to keep the honest
 * "schematic, not to scale" caption, and must never present an unrecognized
 * vehicle as a confidently identified one.
 */
export function recognizeFrameBodyType(
  vehicleType: string | null | undefined,
  vehicleInfo?: string | null
): FrameBodyTypeRecognition {
  // `vehicleType` first: when a dispatcher took the trouble to set it, it beats
  // a model name guessed out of free text.
  const haystacks = [vehicleType ?? "", vehicleInfo ?? ""].filter(Boolean);
  for (const haystack of haystacks) {
    for (const [bodyType, tokens] of BODY_TYPE_TOKENS) {
      for (const token of tokens) {
        if (mentions(haystack, token)) {
          return { bodyType, recognized: true, matched: token };
        }
      }
    }
  }
  return { bodyType: "sedan", recognized: false, matched: null };
}
