/**
 * Client-safe compliance types and predicates. Keep this module free of server
 * imports: the API, dashboard, navigation, and driver profile all share it.
 *
 * ── Two concepts this module deliberately keeps SEPARATE (C-31, spec §4.5) ──
 * THE OPERATOR WINDOW — the 30/60/90 buttons on the Expiring tab.
 *   Category-independent, chosen on screen: "show me everything expiring
 *   within N days," always EXPIRING_SOON_DAYS=30 for the badge tone — making
 *   this per-category would make the "60 days" button lie about what it
 *   shows.
 * THE ALERT THRESHOLD — per-category lead days (FND-2, settings-contract.ts).
 *   "Is this due for a renewal announcement?" This is what the nav badge and
 *   the dashboard card count (scope=due), and what the email half will send.
 * Conflating them was the C-31 shape this comment exists to prevent: a
 * lowered CDL lead time must never retint the Expiring tab's 30-day view, and
 * picking "90 days" on that tab must never change what the badge counts.
 */

/** One authority for every "expiring soon" compliance surface's COLOUR (the
 *  operator window's badge tone) — NOT the alert threshold. See the module
 *  header's C-31 note. */
export const EXPIRING_SOON_DAYS = 30;

/** `window` = the operator's chosen day-count, every row stamped with ITS
 *  OWN leadDays/due for display. `due` = server-resolved: only rows where
 *  daysLeft <= that row's own leadDays, `days` is ignored (spec §4.5 table). */
export const EXPIRING_SCOPES = ["window", "due"] as const;
export type ExpiringScope = (typeof EXPIRING_SCOPES)[number];

/** The `days` value the badge/dashboard card sends alongside scope="due".
 *  compliance-expiring.ts's server IGNORES `days` entirely for that scope
 *  (A4: SQL groups every catalog triple by its OWN resolved lead days and
 *  applies each group's boundary directly, never one flat window) — this is
 *  the schema's own ceiling (complianceExpiringQuerySchema's `.max(365)`),
 *  sent only so the value is always valid regardless of what the server does
 *  with it, never a claim about what the badge actually counts. */
export const MAX_ALERT_WINDOW_DAYS = 365;

/** Hard payload ceiling for the fleet-wide expiring reader. Rows are sorted
 *  soonest-first before the cut, so the cap only ever drops the LEAST urgent
 *  tail — and the response says so instead of truncating silently. */
export const EXPIRING_ROW_CAP = 1_000;

export interface ExpiringDocumentsResult {
  rows: ExpiringDocumentRow[];
  /** True when the response hit EXPIRING_ROW_CAP and dropped the least-urgent tail. */
  truncated: boolean;
}

/**
 * One expired-or-expiring compliance VERSION, read off the spine
 * (ComplianceDocVersion, via src/lib/compliance-expiring.ts). Every row has a
 * real slot and a real version — there is no "profile row" shape anymore
 * (F-2: the second authority that shape existed to reconcile is retired).
 */
export interface ExpiringDocumentRow {
  subjectType: string;
  /** driverId / truckId / trailerId, or "" for an Org-subject row (there is
   *  only one org per request, so no id is needed to route it). */
  subjectId: string;
  /** The name the owner says out loud — never a cuid (C-63). "Company" for an
   *  Org-subject row. */
  subjectName: string;
  category: string;
  docClass: string;
  docId: string;
  versionId: string;
  expirationDate: string;
  daysLeft: number;
  hasFile: boolean;
  /** THE ALERT THRESHOLD (not the operator window — see header) resolved
   *  server-side from settings-contract.ts for this row's (subjectType,
   *  category), never a client-supplied value (C-2). */
  leadDays: number;
  /** daysLeft <= leadDays, resolved server-side. What scope=due filters on. */
  due: boolean;
}

export type ComplianceExpiryState = "expired" | "expiring" | "ok";

/** THE ALERT THRESHOLD half of the same tone contract (see the module header's
 *  C-31 note): colours a row against its OWN resolved `due` flag, never the
 *  flat EXPIRING_SOON_DAYS constant. Used by the Expiring tab's "Days left"
 *  cell (ExpiringDocumentRow.leadDays/due, spec §10) — pure so it is
 *  testable outside a renderer (vitest runs environment:"node", so a
 *  decision left inline in a .tsx component cannot be unit-tested at all). */
export function rowExpiryState(daysLeft: number, due: boolean): ComplianceExpiryState {
  if (daysLeft < 0) return "expired";
  if (due) return "expiring";
  return "ok";
}

export type ComplianceAttentionTone = "danger" | "warning" | undefined;

/** Dashboard tone authority: an expired item outranks merely expiring items. */
export function complianceAttentionTone(
  rows: ReadonlyArray<Pick<ExpiringDocumentRow, "daysLeft">>
): ComplianceAttentionTone {
  if (rows.some((row) => row.daysLeft < 0)) return "danger";
  return rows.length > 0 ? "warning" : undefined;
}
