/**
 * Client-safe PTI / DVIR contract (Phase X — mobile-only foundation, port of
 * the owner's CoDriver checklist product onto this stack).
 *
 * ZERO SERVER IMPORTS (defect class C-8): the native app imports these types
 * and value sets directly (via @billingclerk/shared), so this module must
 * never reach `db`, `with-org`, `storage`, or `pg` — only consts, types, and
 * pure functions, matching expense-contract.ts / workflow-contract.ts.
 *
 * The value sets mirror the comment-documented String unions on the new
 * Prisma models (PtiInspection.type/status, PtiItemResult.result,
 * PtiDefect.severity/status, PtiChecklistTemplate.equipmentType) — keep both
 * in lockstep with prisma/schema.prisma.
 */

export const PTI_EQUIPMENT_TYPES = ["CarHaulTruck", "HotshotTruck"] as const;
export type PtiEquipmentType = (typeof PTI_EQUIPMENT_TYPES)[number];
export function isPtiEquipmentType(value: string): value is PtiEquipmentType {
  return (PTI_EQUIPMENT_TYPES as readonly string[]).includes(value);
}

export const PTI_TYPES = ["PreTrip", "PostTrip"] as const;
export type PtiType = (typeof PTI_TYPES)[number];

/** PtiInspection.status — one-shot submission, no Draft (contrast eBOL's
 *  Draft→PickupSigned→Completed machine). Terminal Voided is admin-only. */
export const PTI_STATUSES = ["Completed", "Voided"] as const;
export type PtiStatus = (typeof PTI_STATUSES)[number];

export const PTI_ITEM_RESULTS = ["Pass", "Fail", "NA"] as const;
export type PtiItemResultValue = (typeof PTI_ITEM_RESULTS)[number];

export const PTI_DEFECT_SEVERITIES = ["Minor", "NeedsRepair", "OutOfService"] as const;
export type PtiDefectSeverity = (typeof PTI_DEFECT_SEVERITIES)[number];
export function isPtiDefectSeverity(value: string): value is PtiDefectSeverity {
  return (PTI_DEFECT_SEVERITIES as readonly string[]).includes(value);
}

export const PTI_DEFECT_STATUSES = ["Open", "Repaired", "DeferredSafe"] as const;
export type PtiDefectStatus = (typeof PTI_DEFECT_STATUSES)[number];

/** When a checklist item applies only to part of the day's rig.
 *  `loaded` — securement / height; N/A bobtail or empty.
 *  `trailer` — describes the TOWED unit; N/A bobtail, and the 396.13(c)
 *    filter for a prior report taken with a different trailer.
 *  `screwDeck` — equipment-dependent (screw-deck lift-nut wear gauge). */
export const PTI_ITEM_CONDITIONALS = ["loaded", "trailer", "screwDeck"] as const;
export type PtiItemConditional = (typeof PTI_ITEM_CONDITIONALS)[number];

/** One checklist item definition inside a template section. `critical: true`
 *  means a Fail REQUIRES a note (server-enforced — pti-validation.ts) and
 *  strongly requests a photo (client-side nudge only, not server-enforced in
 *  this slice).
 *
 *  `help` / `federalPart` / `conditional` are ADDITIVE v2 template content
 *  (2026-09-09): all optional, so a stored v1 template row keeps validating
 *  and an older client's `z.object` strips what it does not know.
 */
export interface PtiChecklistItemDef {
  key: string;
  label: string;
  critical: boolean;
  /** One line of "what to look for". CVSA/Cottrell thresholds live HERE,
   *  never in the label. */
  help?: string;
  /** Which of the 49 CFR 392.7 / 396.11(a)(1) parts this item covers, so the
   *  record can print "11/11 federal parts inspected". */
  federalPart?: string;
  conditional?: PtiItemConditional;
}

export interface PtiChecklistSectionDef {
  key: string;
  label: string;
  items: PtiChecklistItemDef[];
  /** 1-based position in the driver's physical walk (CDL seven-step order).
   *  Additive; absent on v1 content, where array order is the only order. */
  walkOrder?: number;
}

/** Does this item describe the TOWED unit? 49 CFR 396.13(c): a driver need not
 *  review prior defects on a towed unit no longer part of the combination.
 *  Deliberately NARROW — under-filtering only shows the driver one extra row
 *  to confirm, while over-filtering hides a defect the law says he must
 *  review. */
export function isPtiTrailerScopedItem(item: PtiChecklistItemDef): boolean {
  return item.conditional === "trailer" || item.conditional === "loaded";
}

/** The active template for one equipment type, as the native app renders it
 *  (full sections so the checklist can be drawn offline). */
export interface MobilePtiTemplate {
  id: string;
  equipmentType: PtiEquipmentType;
  name: string;
  /** Per-org sequence number (max+1 at seed) — NOT the content generation. */
  version: number;
  /** Which generation of the FROZEN seed content this row carries
   *  (PTI_TEMPLATE_CONTENT_VERSION). 1 = the 49-item v1 checklist, 2 = the
   *  19-item / 5-zone walk-order content. The client picks its renderer from
   *  this, never from `version`. Additive — absent from an older server. */
  contentVersion: number;
  sections: PtiChecklistSectionDef[];
}

/** WHY GET /pti/today's equipmentOptions came back empty.
 *
 *  There is exactly ONE reason left. A pre-trip inspection is a DOT inspection
 *  of the driver's own rig, performed before a shift whether or not anything is
 *  dispatched, so the absence of a load or a trip can no longer empty the list
 *  (owner ruling, 2026-09-08). `no_active_job` was retired with that ruling: it
 *  produced a "No active load or trip" slab on Today that contradicted the
 *  driver's own Route queue.
 *
 *  Optional on the wire (see MobilePtiTodayStatus): an older server simply
 *  omits the field, and the client must treat a missing reason as the generic
 *  no_truck_linked copy. Narrowing the union is safe in that direction — a
 *  shipped client's parser still accepts the value it no longer receives.
 *
 *  2026-09-09 adds a SECOND reason. `unit_out_of_service` is the dead-end
 *  guard from the PTI redesign (C-26): a rig grounded by an OutOfService
 *  defect is excluded from `equipmentOptions` entirely, and without a named
 *  reason the driver got the generic "no rig assigned" slab and no way to
 *  learn that the shop, not dispatch, is the fix. WIDENING the union is the
 *  direction that needs care — a shipped client's `z.enum` REFUSES a value it
 *  has never seen, so the field stays optional on the wire and the client's
 *  parser must tolerate an unknown reason as the generic case. */
export const PTI_EQUIPMENT_EMPTY_REASONS = [
  "no_truck_linked",
  "unit_out_of_service",
] as const;
export type PtiEquipmentEmptyReason = (typeof PTI_EQUIPMENT_EMPTY_REASONS)[number];

/** One real rig currently assigned to the authenticated driver. The ids are
 * the safety authority; unit-number labels are display snapshots only. */
export interface MobilePtiEquipmentOption {
  routine?: import("../pti-policy-contract").PtiOccurrenceView;
  id: string;
  truckId: string;
  truckUnitNumber: string;
  trailerId: string | null;
  trailerUnitNumber: string | null;
  tripId: string | null;
  equipmentType: PtiEquipmentType;
  templateId: string;
  label: string;
  /** The last completed inspection on THIS rig — any driver's, because the
   *  report belongs to the equipment (49 CFR 396.11/396.13), not to the
   *  person. `null` when the rig has never been inspected. Additive: absent
   *  from an older server, so the client must treat `undefined` as `null`. */
  lastInspection?: MobilePtiLastInspection | null;
  /** 396.13(b): the driver must review and sign the previous report ONLY when
   *  it listed defects. SERVER-DERIVED from `lastInspection.defects` after the
   *  396.13(c) towed-unit filter — never a client claim. */
  reviewRequired?: boolean;
}

/** One defect carried on a PREVIOUS inspection, shown on the review gate.
 *  C-18: the deciding fact — the driver's note AND the carrier's
 *  certification (status + resolutionNote) — is on screen, never withheld. */
export interface MobilePtiPriorDefect {
  id: string;
  sectionKey: string;
  itemKey: string;
  /** Template label resolved server-side from the PRIOR inspection's own
   *  template, so a v1 defect still reads as a sentence under a v2 client. */
  label: string;
  severity: PtiDefectSeverity;
  status: PtiDefectStatus;
  note: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  /** Does TODAY's template still carry this section/item?
   *
   *  A defect raised under the v1 checklist — or on the other equipment
   *  type — has no row in today's walk to carry forward into. The gate must
   *  therefore offer "Still present" as a plain ACKNOWLEDGEMENT for such a
   *  row (no Fail is possible, and the server does not demand one), and only
   *  pre-fill a Fail when this is true. Additive; absent on an older server,
   *  where the client should assume `true` and keep today's behaviour. */
  onTodaysChecklist?: boolean;
}

/** The previous report for one rig, as the 396.13 review gate renders it. */
export interface MobilePtiLastInspection {
  id: string;
  type: PtiType;
  /** Day-grain UTC string (YYYY-MM-DD) — never a Date across the wire. */
  shiftDate: string;
  completedAt: string;
  driverName: string;
  safeToOperate: boolean;
  /** Already filtered per 396.13(c): defects on a towed unit that is no
   *  longer in the combination are dropped server-side. */
  defects: MobilePtiPriorDefect[];
}

/** What the driver decided about ONE prior defect on the review gate.
 *  `Confirmed` — read and acknowledged (the default). `StillPresent` — the
 *  defect is carried forward, and today's grid MUST therefore carry a Fail on
 *  the same section/item or the submission is refused `invalid_prior_review`
 *  (a record may not contradict itself). A driver can never CLEAR a defect —
 *  only the carrier certifies a repair under 396.11(a)(3). */
export const PTI_PRIOR_REVIEW_DISPOSITIONS = ["Confirmed", "StillPresent"] as const;
export type PtiPriorReviewDisposition = (typeof PTI_PRIOR_REVIEW_DISPOSITIONS)[number];

/** One zone's dwell time, captured silently by the client. Telemetry only —
 *  NEVER a gate (Motive has no minimum-duration setting; feedback beat
 *  friction in PMC3050460). */
export interface MobilePtiZoneTiming {
  zoneKey: string;
  enteredAt: string;
  /** NULL when the zone was entered but never cleared — a conditional zone
   *  marked N/A, or a walk the driver abandoned and resumed. Stored as-is:
   *  "he stood here and never finished" is exactly the signal the weekly
   *  pencil-whip review wants, and coercing it to a timestamp would invent
   *  a dwell time that never happened. */
  clearedAt: string | null;
}

export interface MobilePtiItemResult {
  sectionKey: string;
  itemKey: string;
  result: PtiItemResultValue;
  note: string | null;
}

export interface MobilePtiDefect {
  id: string;
  sectionKey: string;
  itemKey: string;
  severity: PtiDefectSeverity;
  status: PtiDefectStatus;
  note: string | null;
}

/** One full inspection submission, as echoed back by POST /api/mobile/v1/pti
 *  (including a byte-stable replay). */
export interface MobilePtiInspection {
  id: string;
  type: PtiType;
  truckId: string | null;
  trailerId: string | null;
  tripId: string | null;
  truckLabelSnapshot: string | null;
  trailerLabelSnapshot: string | null;
  equipmentLabel: string | null;
  /** Day-grain UTC string (YYYY-MM-DD) — never a Date across the wire (a
   *  serialized Date can shift the day backwards in US time zones). */
  shiftDate: string;
  odometer: number | null;
  startedAt: string;
  completedAt: string;
  durationSec: number;
  /** Derived at READ time from durationSec (< 60s), never a stored column
   *  (C-4 precedent: derive, don't duplicate a stored fact). */
  flaggedQuick: boolean;
  hasDefects: boolean;
  safeToOperate: boolean;
  status: PtiStatus;
  items: MobilePtiItemResult[];
  defects: MobilePtiDefect[];
}

/** One row in the history window (GET /api/mobile/v1/pti?days=). Summary
 *  only — no item grid, to keep a multi-week list light; a future detail
 *  route can fetch the full MobilePtiInspection by id. */
export interface MobilePtiHistoryEntry {
  id: string;
  type: PtiType;
  truckId: string | null;
  trailerId: string | null;
  tripId: string | null;
  truckLabelSnapshot: string | null;
  trailerLabelSnapshot: string | null;
  equipmentLabel: string | null;
  shiftDate: string;
  odometer: number | null;
  startedAt: string;
  completedAt: string;
  durationSec: number;
  flaggedQuick: boolean;
  hasDefects: boolean;
  safeToOperate: boolean;
  defectCount: number;
  status: PtiStatus;
}

export interface MobilePtiDefectQueueEntry {
  id: string;
  inspectionId: string;
  inspectionType: PtiType;
  shiftDate: string;
  driverName: string;
  truckId: string | null;
  trailerId: string | null;
  truckLabelSnapshot: string | null;
  trailerLabelSnapshot: string | null;
  sectionKey: string;
  itemKey: string;
  severity: PtiDefectSeverity;
  status: PtiDefectStatus;
  note: string | null;
  reportedAt: string;
}

/** GET /api/mobile/v1/pti/today response body. */
export interface MobilePtiTodayStatus {
  /** Missing on older servers; native clients default to requiring evidence. */
  requireDefectPhoto?: boolean;
  /** Driver-local day key resolved from the request's validated IANA zone. */
  shiftDate: string;
  today: {
    preTrip: { completed: boolean; inspectionId: string | null };
    postTrip: { completed: boolean; inspectionId: string | null };
  };
  /** Consecutive-day streak (Set-of-days form — pti-day.ts#computePtiStreak),
   *  counting ANY completed PTI (pre- or post-trip) per shift day. */
  streak: number;
  /** Assigned, active equipment only. Empty means dispatch must assign a rig
   * before the driver can begin an inspection. */
  equipmentOptions: MobilePtiEquipmentOption[];
  /** WHY equipmentOptions is empty. Present only when equipmentOptions is
   *  empty; ABSENT (not null) otherwise, and absent entirely on a server
   *  that predates this field — additive, never a breaking change for an
   *  older client's parse. */
  equipmentEmptyReason?: PtiEquipmentEmptyReason;
  /** Active template versions referenced by the equipment options. */
  templates: MobilePtiTemplate[];
  /** Backward-compatible default; new clients select by option.templateId. */
  template: MobilePtiTemplate;
}
