/**
 * eBOL v1 (Phase 1b) — shared inspection constants, types, and pure helpers.
 *
 * ZERO SERVER IMPORTS (defect class C-8): this module is imported by the
 * "use client" capture page and the print document as well as by server lib
 * (inspection.ts / inspection-read.ts / validation.ts). It must never import
 * db / with-org / storage / qbo or anything that transitively pulls a Node
 * builtin into a client bundle — the invoice-status.ts precedent. Keep it to
 * consts, types, and pure functions only.
 *
 * The value sets mirror the comment-documented String unions on the Prisma
 * models (LoadInspection.status, InspectionPhoto/Damage/Token.phase,
 * LoadInspection.*Conditions CSV, InspectionDamage.code) — keep both in
 * lockstep with prisma/schema.prisma.
 */

/** The two capture sessions of one BOL — origin and destination. */
export const INSPECTION_PHASES = ["Pickup", "Delivery"] as const;
export type InspectionPhase = (typeof INSPECTION_PHASES)[number];

/**
 * LoadInspection.status union. Transition table (enforced SERVER-SIDE via
 * single-use updateMany — defect classes C-2/C-7; predicate: canSignPhase):
 *   pickup-sign:   Draft → PickupSigned
 *   delivery-sign: PickupSigned → Completed
 *   void (admin):  any → Voided (terminal)
 */
export const INSPECTION_STATUSES = ["Draft", "PickupSigned", "Completed", "Voided"] as const;
export type InspectionStatus = (typeof INSPECTION_STATUSES)[number];

/** Per-phase inspection-condition checkboxes (SD/Ship.Cars census parity).
 *  Stored as a CSV of these tokens on pickupConditions/deliveryConditions. */
export const INSPECTION_CONDITIONS = ["Dark", "Snow", "Rain", "DirtyVehicle"] as const;
export type InspectionCondition = (typeof INSPECTION_CONDITIONS)[number];

export const INSPECTION_CONDITION_LABELS: Record<InspectionCondition, string> = {
  Dark: "Dark",
  Snow: "Snow",
  Rain: "Rain",
  DirtyVehicle: "Dirty Vehicle",
};

/** The 19-code damage legend (Super Dispatch set) — code → display label.
 *  InspectionDamage.code stores the key; documents render "S — Scratched". */
export const DAMAGE_CODES = {
  BR: "Broken",
  CH: "Chipped",
  CR: "Cracked",
  D: "Dented",
  F: "Faded",
  FF: "Foreign Fluid",
  FT: "Flat Tire",
  G: "Gouge",
  HD: "Hail Damage",
  LC: "Loose Contents",
  M: "Missing",
  MD: "Major Damage",
  MS: "Multiple Scratches",
  O: "Other",
  PC: "Paint Chip",
  R: "Rubbed",
  RU: "Rust",
  S: "Scratched",
  SC: "Scuffed",
} as const;
export type DamageCode = keyof typeof DAMAGE_CODES;
/** The codes as a list (zod enum input, legend rendering order). */
export const DAMAGE_CODE_LIST = Object.keys(DAMAGE_CODES) as DamageCode[];

/** Server-enforced ceiling of photos per phase (also the UI count badge max). */
export const INSPECTION_PHOTO_CAP = 30;

/**
 * S5 — guided eight-photo checklist, matching the field workflow evidenced in
 * Ship.Cars: odometer, four sides, roof, keys, and VIN. The server treats each
 * value as a required evidence label. Phase 4 makes every slot mandatory before
 * signature; an unlabeled or silently missing photo never satisfies a slot.
 */
export const PHOTO_ANGLES = [
  "odometer",
  "left",
  "front",
  "right",
  "rear",
  "top",
  "keys",
  "vin",
] as const;
export type PhotoAngle = (typeof PHOTO_ANGLES)[number];

export const PHOTO_ANGLE_LABELS: Record<PhotoAngle, string> = {
  odometer: "Odometer",
  left: "Left side",
  front: "Front",
  right: "Right side",
  rear: "Rear",
  top: "Top",
  keys: "Keys",
  vin: "VIN number",
};

/** Vehicle-frame views in the guided checklist. */
export const EXTERIOR_ANGLES = ["left", "front", "right", "rear", "top"] as const;

/** Required evidence slots not represented by at least one uploaded photo. */
export function missingRequiredPhotoAngles(
  angles: readonly (string | null | undefined)[]
): PhotoAngle[] {
  const present = new Set(angles.filter((angle): angle is string => typeof angle === "string"));
  return PHOTO_ANGLES.filter((angle) => !present.has(angle));
}

/** Server-enforced ceiling of structured damage entries per phase (mirrors the
 *  photo cap; a legal BOL doesn't carry unbounded rows). */
export const INSPECTION_DAMAGE_CAP = 100;

/**
 * S4 — car-frame marker placement. InspectionDamage.view names which of the 5
 * schematic frames (vehicle-frames.tsx) a marker sits on; x/y are normalized
 * 0..1 within that frame's SVG viewBox. Kept HERE (not in vehicle-frames.tsx)
 * because validation.ts's zod schema needs the value list and validation.ts
 * must not import a "use client"-adjacent module — inspection-shared.ts is the
 * one zero-server-import module both already share.
 */
export const FRAME_VIEW_LIST = ["left", "right", "front", "rear", "top"] as const;
export type FrameViewValue = (typeof FRAME_VIEW_LIST)[number];

// ── Pure helpers ───────────────────────────────────────────────────────────

/**
 * Parse a stored conditions CSV ("Dark,Rain") into validated tokens. Unknown
 * tokens and duplicates are dropped (never trusted through to the UI/doc);
 * null/empty → []. Total: never throws.
 */
export function conditionsToArray(csv: string | null | undefined): InspectionCondition[] {
  if (!csv) return [];
  const valid = new Set<string>(INSPECTION_CONDITIONS);
  const out: InspectionCondition[] = [];
  for (const raw of csv.split(",")) {
    const token = raw.trim();
    if (valid.has(token) && !out.includes(token as InspectionCondition)) {
      out.push(token as InspectionCondition);
    }
  }
  return out;
}

/**
 * Serialize condition tokens to the stored CSV. Unknown tokens and duplicates
 * are dropped, so arrayToConditions(conditionsToArray(csv)) is a clean
 * round-trip and garbage can never round-trip INTO the column.
 */
export function arrayToConditions(tokens: readonly string[] | null | undefined): string {
  if (!tokens || tokens.length === 0) return "";
  const valid = new Set<string>(INSPECTION_CONDITIONS);
  const out: string[] = [];
  for (const raw of tokens) {
    const token = raw.trim();
    if (valid.has(token) && !out.includes(token)) out.push(token);
  }
  return out.join(",");
}

/**
 * Does this phase's recorded condition list forbid the clean claim?
 *
 * "It was dark", "it was raining", "the car was filthy" are all one statement:
 * the driver could not see the whole vehicle. A walk-around made under a stated
 * visibility limitation cannot ALSO be reported as a clean inspection — that is
 * a claim the record already contradicts, printed on a document somebody signs.
 * Before this predicate existed the two facts lived on the same row and no layer
 * compared them, so the chips were drawn, stored, printed, and ignored.
 *
 * ONE authority, called by three layers that hold different shapes:
 * `apps/mobile` keeps a validated `InspectionCondition[]` on the durable
 * session, the database keeps the CSV — so this accepts both rather than
 * letting each layer spell the rule its own way (defect class C-17: the fix
 * that lands in the helper and never reaches the caller).
 *
 * Reads the RAW value, deliberately NOT `conditionsToArray(...)`. That parser
 * drops tokens it does not recognise, so a column holding a future or corrupted
 * token would parse to `[]` and read as "nothing was recorded" — which turns an
 * unknown into a clean claim. Anything non-blank means somebody recorded
 * something, and the safe direction for a legal assertion is to withhold it.
 */
export function conditionsForbidCleanClaim(
  recorded: string | readonly string[] | null | undefined
): boolean {
  if (recorded === null || recorded === undefined) return false;
  if (typeof recorded === "string") return recorded.trim().length > 0;
  return recorded.some((token) => typeof token === "string" && token.trim().length > 0);
}

/**
 * The transition predicate: may `phase` still be signed (and therefore still be
 * edited — field saves / photos / damages are allowed ONLY while the phase is
 * signable)? Pickup only from Draft; Delivery only after pickup is signed.
 * Completed/Voided: nothing.
 */
export function canSignPhase(status: string, phase: InspectionPhase): boolean {
  if (phase === "Pickup") return status === "Draft";
  return status === "PickupSigned";
}

/** Has this phase been signed? Keyed on the signedAt stamp (NOT status alone:
 *  a Completed inspection whose pickup form was skipped has pickup UNsigned). */
export function isPhaseSigned(
  inspection: {
    pickupSignedAt?: Date | string | null;
    deliverySignedAt?: Date | string | null;
  },
  phase: InspectionPhase
): boolean {
  return Boolean(phase === "Pickup" ? inspection.pickupSignedAt : inspection.deliverySignedAt);
}

/**
 * The public capture page's phase-level state (C-2): "done" is READ-ONLY, whether
 * because this phase is already signed OR because the inspection's status can no
 * longer sign it (e.g. a Pickup link on a Completed inspection whose pickup was
 * skipped — every mutation would 409, so we must not draw an "active" form).
 * "active" only when the phase is both unsigned AND still signable.
 */
export function computeInspectLinkState(
  inspection: {
    status: string;
    pickupSignedAt?: Date | string | null;
    deliverySignedAt?: Date | string | null;
  },
  phase: InspectionPhase
): "done" | "active" {
  if (isPhaseSigned(inspection, phase)) return "done";
  return canSignPhase(inspection.status, phase) ? "active" : "done";
}

// ── View-model types ───────────────────────────────────────────────────────
// InspectionVM is the printable BOL document (assembled server-side by
// inspection-read.ts, rendered by the .print-document component). It carries
// photo/damage IDs ONLY — storage keys NEVER leave the server (audit #1);
// images are served by id through org-scoped routes.

/** Carrier header block on the BOL (org identity — invoice-header source fields). */
export interface InspectionCompany {
  name: string;
  address: string | null;
  phone: string | null;
  usDot: string | null;
}

/** The load being hauled, as printed in the BOL header + Section A. */
export interface InspectionLoadInfo {
  loadNumber: string | null;
  origin: string;
  destination: string;
  vehicleInfo: string | null;
  vehicleColor: string | null;
  vehicleType: string | null;
  vin: string | null;
  driverName: string | null;
  driverPhone: string | null;
}

/** Pickup-phase capture as rendered on the document. Dates are ISO strings. */
export interface InspectionPickupVM {
  odometer: number | null;
  conditions: InspectionCondition[];
  comments: string | null;
  consignorName: string | null;
  consignorPhone: string | null;
  lat: number | null;
  lng: number | null;
  /** When the GPS FIX was taken — not when the signature was. Null on any row
   *  signed before provenance was recorded, which is the honest answer. */
  locationAt: string | null;
  locationAccuracyM: number | null;
  /**
   * When the driver affirmatively reported no damage at origin, or null.
   *
   * Null is NOT "the vehicle was clean" — it is "no condition review was ever
   * recorded", which is the truth about every row signed before the attestation
   * existed and about every legacy client. The document must keep those two
   * apart; conflating them is the false claim this field exists to remove.
   */
  conditionNoDamageAt: string | null;
  signedAt: string | null;
}

/** Delivery-phase capture as rendered on the document. */
export interface InspectionDeliveryVM {
  odometer: number | null;
  conditions: InspectionCondition[];
  exception: string | null;
  consigneeName: string | null;
  consigneePhone: string | null;
  keysCount: number | null;
  remotesCount: number | null;
  headrestsCount: number | null;
  lat: number | null;
  lng: number | null;
  /** See the pickup block: fix time, not signature time. */
  locationAt: string | null;
  locationAccuracyM: number | null;
  /** See the pickup block. The delivery author is not determinable from the
   *  row, so nothing downstream may name one. */
  conditionNoDamageAt: string | null;
  signedAt: string | null;
}

/** A photo reference — ID ONLY, never a storage key. */
export interface InspectionPhotoVM {
  id: string;
  caption: string | null;
  phase: InspectionPhase;
  /** Guided-checklist angle token (PHOTO_ANGLES), null for free/extra photos. */
  angle: string | null;
  /** The condition mark this shot is a close-up of (§7), null for every
   *  required-angle photo and every pre-§7 row. */
  damageId: string | null;
}

/** A structured damage entry. code is a DAMAGE_CODES key (render via the map).
 *  view/x/y (S4 car-frame marker) are null on list-only entries (no diagram
 *  placement) — additive, never required. */
export interface InspectionDamageVM {
  id: string;
  phase: InspectionPhase;
  code: string;
  area: string | null;
  note: string | null;
  view: FrameViewValue | null;
  x: number | null;
  y: number | null;
  /** The context photo the mark was placed on (§7), null on list-only entries
   *  and every pre-§7 row. */
  anchorPhotoId: string | null;
}

/** Signature PRESENCE per role — booleans only. The signature IMAGES are served
 *  by an id-based org-scoped route; their storage keys never enter the VM. */
export interface InspectionSignaturesVM {
  consignor: boolean;
  pickupDriver: boolean;
  consignee: boolean;
}

/** The full printable BOL document. */
export interface InspectionVM {
  id: string;
  status: string;
  company: InspectionCompany;
  load: InspectionLoadInfo;
  pickup: InspectionPickupVM;
  delivery: InspectionDeliveryVM;
  photos: InspectionPhotoVM[];
  damages: InspectionDamageVM[];
  signatures: InspectionSignaturesVM;
  createdAt: string;
}

// ── Public capture-page state (GET /api/inspect/state) ────────────────────

/** Link states the public page renders. "done" = this phase already signed
 *  (read-only summary); "active" = capture in progress. */
export type InspectLinkState = "invalid" | "expired" | "revoked" | "done" | "active";

/** Captured-so-far fields for the link's phase (party = consignor at pickup,
 *  consignee at delivery; comments = driver comments / consignee exception).
 *  Delivery-only counters are null on a Pickup link. */
export interface InspectStateFields {
  odometer: number | null;
  conditions: InspectionCondition[];
  comments: string | null;
  partyName: string | null;
  partyPhone: string | null;
  keysCount: number | null;
  remotesCount: number | null;
  headrestsCount: number | null;
}

/** The resolvable-link payload (state "done" | "active"). */
export interface InspectStateActiveVM {
  state: "done" | "active";
  phase: InspectionPhase;
  orgName: string;
  load: {
    loadNumber: string | null;
    vehicleInfo: string | null;
    vehicleColor: string | null;
    vehicleType: string | null;
    vin: string | null;
    /** Driver on the load — the pickup sign step shows whose signature the
     *  driver section collects (the stored name of record comes from Load). */
    driverName: string | null;
    /** The stop this phase captures: origin for Pickup, destination for Delivery. */
    stopAddress: string;
  };
  fields: InspectStateFields;
  photos: { id: string; caption: string | null; angle: string | null }[];
  damages: {
    id: string;
    code: string;
    area: string | null;
    note: string | null;
    view: FrameViewValue | null;
    x: number | null;
    y: number | null;
  }[];
  photoCap: number;
  /** Whether the OTHER phase is already signed (read-only context banner). */
  otherPhaseSigned: boolean;
}

/** Discriminated public-page state: dead links carry no tenant data at all. */
export type InspectStateVM = { state: "invalid" | "expired" | "revoked" } | InspectStateActiveVM;
