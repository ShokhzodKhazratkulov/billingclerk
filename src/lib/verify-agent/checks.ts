import { isBilled } from "@/lib/invoice-status";
import { formatUSD } from "@/lib/money";
import {
  evaluateParseUnconfirmed,
  evaluateRouteMismatch,
  evaluateVinMismatch,
} from "./identity-checks";

export { normalizeEndpoint, normalizeVin } from "./identity-checks";

/**
 * Money-verify agent (PR D3) — the PURE decision core. No db/with-org/fetch: this
 * module is DETERMINISTIC CODE that, given a load's already-snapshotted facts
 * (birth Document parse, linked-doc count, the newest doc's timestamp, and the
 * money-edit AuditLog rows), decides which verify findings fire and builds each
 * finding's stable fingerprint. run.ts does the RLS-governed I/O and passes the
 * facts in as DATA; every rule below is unit-testable in isolation.
 *
 * DOCTRINE (locked): runtime AI = NONE. Extraction was snapshotted at ingest
 * (Document.parsedGrossCents / parsedData). This agent NEVER mutates money — a
 * finding is an INFORMATIONAL card; the human resolves it through normal edit
 * surfaces. "LLM at edges, money in code."
 *
 * MONEY (C-5): every amount here is integer CENTS (Financials.grossRate,
 * Document.parsedGrossCents, the audit diff's cents), compared as integers only —
 * never coerced, never rounded (money.ts owns conversion; we only DIFF).
 */

/**
 * LEGACY CUTOFF (locked doctrine): only judge loads CREATED on/after this instant.
 * Document rows began existing on 2026-07-10 (D1 shipped the substrate); the 1,268
 * pre-cutoff legacy loads have NO birth document and never will, so judging them
 * would flood the inbox with unfixable no-doc cards for history nobody can attach a
 * ratecon to. A load created before this day is PERMANENTLY exempt from every check.
 * UTC midnight of the cutoff day — a load's createdAt < this is legacy.
 */
export const VERIFY_LEGACY_CUTOFF = new Date("2026-07-10T00:00:00.000Z");

/** The verify checks — also the AgentAction.actionType verbs (run.ts writes these;
 *  the decide route + inbox key off them). gross-mismatch/no-doc/post-doc-drift are
 *  the MONEY-finding family (mutually exclusive per load — evaluateLoad picks one).
 *  vin-mismatch/route-mismatch (v1.1) are ADDITIVE identity checks that coexist with
 *  a money finding on the same load. */
export const VERIFY_CHECK_TYPES = [
  "gross-mismatch",
  "no-doc",
  "post-doc-drift",
  "vin-mismatch",
  "route-mismatch",
  "parse-unconfirmed",
] as const;
export type VerifyCheckType = (typeof VERIFY_CHECK_TYPES)[number];

export { parseDocIdentity, parseDocVerification } from "./document-facts";

/** actionType strings on the AgentAction row (one per check). Namespaced with the
 *  agent's verb style so the inbox/decide layer can bound eligibility by string. */
export const VERIFY_ACTION_TYPE: Record<VerifyCheckType, string> = {
  "gross-mismatch": "verify_gross_mismatch",
  "no-doc": "verify_no_doc",
  "post-doc-drift": "verify_post_doc_drift",
  "vin-mismatch": "verify_vin_mismatch",
  "route-mismatch": "verify_route_mismatch",
  "parse-unconfirmed": "verify_parse_unconfirmed",
};

/** Is a load's createdAt on/after the legacy cutoff (i.e. judgeable at all)? A
 *  pre-cutoff load is permanently exempt from every check. */
export function isAfterLegacyCutoff(loadCreatedAt: Date | string): boolean {
  return new Date(loadCreatedAt).getTime() >= VERIFY_LEGACY_CUTOFF.getTime();
}

/** The minimal shape of a parse-bearing Document the checks reason over. The
 *  parsedVin/parsedOrigin/parsedDestination fields (v1.1) are pulled from the
 *  Document.parsedData snapshot's `vin`/`origin`/`destination` keys (the parse-
 *  document.ts schema names — "City, State" strings for origin/destination, a full
 *  VIN string for vin); null when the snapshot is absent or lacks that key. */
export interface DocFact {
  id: string;
  filename: string | null;
  /** Document.kind — what the file IS ("ratecon" | "evidence"), declared at attach/
   *  ingest (NOT derived from `source`). This is the ONE truth for verify-COMPARAND
   *  eligibility (see newestParseBearingDoc): ONLY kind==="ratecon" can become the
   *  gross/VIN/route a load is checked against. An "evidence" doc (POD/BOL/lumper/
   *  remittance photo) can NEVER be a comparand — a parsed dollar figure on a POD (a
   *  lumper fee, a printed BOL total) must never drive verification (F1). Optional so
   *  pre-v1.1 callers/tests need no change; an absent/unknown kind is treated as
   *  ineligible (fail-safe — same posture as the column's DEFAULT 'evidence'). */
  kind?: string | null;
  /** Integer CENTS from the ingest parse, or null when nothing usable was extracted. */
  parsedGrossCents: number | null;
  createdAt: Date | string;
  /** parsedData.vin — the VIN the ratecon parse extracted (raw string), or null. */
  parsedVin?: string | null;
  /** parsedData.origin — the pickup "City, State" the parse extracted, or null. */
  parsedOrigin?: string | null;
  /** parsedData.destination — the delivery "City, State" the parse extracted, or null. */
  parsedDestination?: string | null;
  /** v1.2 LOCAL parse-verification (Document.verification). TRI-STATE: true=the claim
   *  was found in the doc's own text, false=searched+ABSENT (the only failure), null/
   *  undefined=couldn't check. parse-unconfirmed fires on an EXPLICIT false only. */
  verifyGrossConfirmed?: boolean | null;
  verifyVinConfirmed?: boolean | null;
}

/** One money-edit AuditLog row's minimal shape (the D2 load.update trail). */
export interface AuditFact {
  createdAt: Date | string;
  /** The raw AuditLog.changes STRING (JSON of {before,after}, or a legacy/absent
   *  shape). Parsed defensively — never trusted to be well-formed. */
  changes: string | null;
}

/** All the already-fetched facts about ONE load, handed to the pure evaluator. */
export interface LoadFacts {
  loadId: string;
  /** Canonical Billing order when the load belongs to the P6 order model. */
  orderId?: string | null;
  loadNumber: string | null;
  customerName: string;
  /** Load workflow state. `no-doc` is actionable only after delivery. */
  loadStatus: string;
  /** Financials lifecycle state. Paid invoices never need a missing-doc nag. */
  invoiceStatus: string;
  /** Financials invoice identity. A populated number means Billing has already
   *  created the invoice even if a legacy status was not advanced correctly. */
  invoiceNumber: string | null;
  loadCreatedAt: Date | string;
  /** Current settlement gross (integer cents) — Financials.grossRate. */
  currentGrossCents: number;
  /** True when one commercial order has been allocated across multiple driver
   * loads. The rate confirmation describes the order total, not one allocation. */
  isSplitOrder?: boolean;
  /** Only one load represents an order-level finding in the Inbox. False means
   * this sibling must not mint a duplicate card for the shared document/money. */
  isPrimaryOrderLoad?: boolean;
  /** Every linked Document for the load (ANY source), newest-last order not assumed. */
  documents: DocFact[];
  /** Money-edit AuditLog rows for the load (action "load.update"), any order. */
  audits: AuditFact[];
  /** System-of-record VIN on the Load (Load.vin), or null when unset. Compared
   *  against the newest parse-bearing doc's parsedVin (v1.1 vin-mismatch check). */
  vin?: string | null;
  /** Active canonical Order Vehicle VINs; preferred over the flat mirror. */
  vins?: readonly (string | null)[];
  /** System-of-record pickup "City, State" (Load.origin — a non-null column, but
   *  optional here so pre-v1.1 callers/tests need no change). vs doc's parsedOrigin. */
  origin?: string | null;
  /** System-of-record delivery "City, State" (Load.destination). vs parsedDestination. */
  destination?: string | null;
}

/**
 * Explicit production artifacts discovered by the 2026-08-19 live audit.
 * This is intentionally a bounded exact set, not a fuzzy "test-ish" regex that
 * could suppress a real customer's load number. A new fixture identifier must
 * be named here and covered by a test before any producer will ignore it.
 */
const KNOWN_VERIFY_FIXTURE_LOAD_NUMBERS: ReadonlySet<string> = new Set([
  "SMOKE-TEST-001",
]);

export function isKnownVerifyFixtureLoadNumber(loadNumber: string | null): boolean {
  return loadNumber !== null && KNOWN_VERIFY_FIXTURE_LOAD_NUMBERS.has(loadNumber);
}

/**
 * A money field's before/after as pulled from a defensively-parsed audit diff.
 * Cents when a real integer amount was present on that side; null means "absent or
 * unusable on this side" (never coerced to 0 — C-5). Both null = the field wasn't
 * part of this edit.
 */
export interface MoneyDiff {
  before: number | null;
  after: number | null;
}

/** The money fields a post-doc-drift card cares about. paidAmountCents/invoiceStatus
 *  are DELIBERATELY excluded — they are payment lifecycle, not a doc contradiction. */
export interface DriftFields {
  grossRate?: MoneyDiff;
  driverPay?: MoneyDiff;
}

/**
 * Defensively pull grossRate/driverPay before/after out of a raw AuditLog.changes
 * string (D2's `{before:{...}, after:{...}}` shape). TOTAL + never throws: a null,
 * a non-JSON string, a primitive, an array, the legacy status-only `{after:{status}}`
 * shape, or a blob missing before/after all yield an EMPTY DriftFields (no drift
 * fields present) — the caller skips such rows. Only a well-formed object whose
 * before/after carry a numeric grossRate/driverPay contributes a MoneyDiff.
 *
 * A field is a MoneyDiff only when at least one side is a finite number; a value
 * that is null/undefined/non-number on a side becomes null on that side (absent),
 * matching moneyEditChanges' own null-means-cleared semantics. A field present on
 * NEITHER side is omitted entirely (the edit didn't touch it).
 */
export function parseDriftFields(changes: string | null): DriftFields {
  if (typeof changes !== "string" || changes.length === 0) return {};
  let obj: unknown;
  try {
    obj = JSON.parse(changes);
  } catch {
    return {}; // malformed JSON — skip, never throw
  }
  if (obj == null || typeof obj !== "object" || Array.isArray(obj)) return {};
  const root = obj as Record<string, unknown>;
  const before = asRecord(root.before);
  const after = asRecord(root.after);
  // Neither side is a usable object (e.g. a primitive/array before+after) → {}.
  if (before == null && after == null) return {};

  const out: DriftFields = {};
  for (const field of ["grossRate", "driverPay"] as const) {
    const bPresent = before != null && field in before;
    const aPresent = after != null && field in after;
    // Omit a field that appears on NEITHER side (the edit didn't touch it). A field
    // present on either side is a candidate diff even if one side is null (cleared).
    if (!bPresent && !aPresent) continue;
    out[field] = { before: numOrNull(before?.[field]), after: numOrNull(after?.[field]) };
  }
  return out;
}

/** Narrow an unknown to a plain object record, else null (arrays/primitives → null). */
function asRecord(v: unknown): Record<string, unknown> | null {
  return v != null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** A finite number, else null (rejects NaN/Infinity/strings/bools — C-5: garbage
 *  money is "absent", never coerced to a value). */
function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Did this audit diff actually MOVE grossRate or driverPay (a doc-contradicting
 *  money edit)? A field where before===after (or the field is absent) is not a move. */
export function driftFieldsChanged(fields: DriftFields): boolean {
  for (const key of ["grossRate", "driverPay"] as const) {
    const d = fields[key];
    if (d && d.before !== d.after) return true;
  }
  return false;
}

/** The Document.kind of a verify COMPARAND — the ONE eligible kind. A "ratecon" is
 *  what a load's rate/VIN/lane is checked against; declared at attach/ingest, NOT
 *  derived from the ingestion surface. Anything else ("evidence" — POD/BOL/lumper/
 *  remittance photo, or an absent/unknown kind) can NEVER be a comparand: a parsed
 *  dollar figure / VIN / lane on such a doc must never become the comparand the
 *  load's real rate is checked against (would fire false gross/VIN/route cards). */
const COMPARAND_KIND = "ratecon";

/** Is this doc eligible to be a verify comparand? True ONLY for a "ratecon"-kind doc
 *  — never "evidence", never an absent/unknown kind (fail-safe). Kind is the one
 *  truth (F1 preserved): whatever surface it arrived on, only a ratecon comparands. */
function isComparandKind(kind: string | null | undefined): boolean {
  return kind === COMPARAND_KIND;
}

/** The newest parse-BEARING COMPARAND document (a "ratecon"-kind doc with
 *  parsedGrossCents NOT NULL), or null when no eligible document carries a usable
 *  parsed gross. Ties broken by later createdAt. A re-attached corrected ratecon
 *  (newer, parse-bearing) SUPERSEDES the old one. "evidence"-kind docs are skipped:
 *  a dollar figure on a POD/BOL/lumper receipt is NOT the load's rate (F1). */
export function newestParseBearingDoc(documents: DocFact[]): DocFact | null {
  let best: DocFact | null = null;
  for (const d of documents) {
    if (d.parsedGrossCents == null) continue;
    if (!isComparandKind(d.kind)) continue; // non-ratecon (evidence) → not a comparand
    if (best == null || new Date(d.createdAt).getTime() > new Date(best.createdAt).getTime()) {
      best = d;
    }
  }
  return best;
}

/** The newest document of ANY kind (parse-bearing or not) — the drift check compares
 *  an edit's timestamp against THIS (the file's existence anchors "after the doc"). */
export function newestDocDate(documents: DocFact[]): Date | null {
  let best: Date | null = null;
  for (const d of documents) {
    const t = new Date(d.createdAt);
    if (best == null || t.getTime() > best.getTime()) best = t;
  }
  return best;
}

/** A single verify finding the sweep produces for a load. */
export interface VerifyFinding {
  checkType: VerifyCheckType;
  /** Human sentence with the real numbers (AgentAction.reasoning + card body). */
  reasoning: string;
  /** The card's display payload (serialized to AgentAction.payload). */
  payload: VerifyPayload;
  /** Stable content fingerprint — an already-open identical finding is not re-carded;
   *  a CHANGED fingerprint expires the old card + creates a new one. */
  fingerprint: string;
}

/** The verify card's display payload (AgentAction.payload JSON). checkType routes the
 *  card renderer; fingerprint pins content-staleness. Loose, display-only. */
export interface VerifyPayload {
  checkType: VerifyCheckType;
  loadId: string;
  orderId?: string;
  loadNumber: string | null;
  brokerName: string;
  fingerprint: string;
  /** gross-mismatch: the two numbers side by side (integer cents) + the doc it disagrees with. */
  currentGrossCents?: number;
  docGrossCents?: number;
  docFilename?: string | null;
  docId?: string;
  docDate?: string;
  /** post-doc-drift: the money diff + when the edit landed, relative to the newest doc. */
  drift?: { field: string; beforeCents: number | null; afterCents: number | null }[];
  editedAt?: string;
  newestDocDate?: string;
  /** vin-mismatch: the system VIN vs the doc VIN, side by side (raw, un-normalized —
   *  the card shows what a human would read; the compare that FIRED used normalized). */
  systemVin?: string;
  docVin?: string;
  /** route-mismatch: the system origin/destination vs the doc's, side by side (raw). */
  systemOrigin?: string;
  docOrigin?: string;
  systemDestination?: string;
  docDestination?: string;
  /** parse-unconfirmed (v1.2): WHICH claims the local check searched for but could not
   *  find in the doc's own text — "gross", "vin", or both. Display-only. */
  unconfirmedFields?: string[];
}

/**
 * Build a load's verify finding, or null when nothing fires. The precedence +
 * mutual-suppression rules (spec §4) live HERE so they're unit-pinned:
 *
 *  1) LEGACY CUTOFF — a pre-cutoff load fires NOTHING (permanent exemption).
 *  2) no-doc — ZERO linked documents (any source) on a delivered load that has
 *     not been billed yet. parsedGrossCents-NULL docs still count as "has doc"
 *     (the file exists; only extraction was unusable).
 *  3) gross-mismatch vs post-doc-drift are MUTUALLY SUPPRESSING for the same load:
 *     - Let doc = the NEWEST parse-bearing document. If current gross EQUALS doc's
 *       parsedGrossCents → the edit converged back to the doc: NO mismatch, NO drift.
 *     - Else if current gross ≠ doc's parsedGrossCents → GROSS-MISMATCH (it WINS the
 *       precedence tie; drift is suppressed even if a post-doc money edit also exists).
 *     - post-doc-drift fires ONLY when there is NO parse-bearing doc to mismatch
 *       against (so gross-mismatch can't apply) BUT a money-edit AuditLog row moved
 *       grossRate/driverPay AFTER the newest document's createdAt.
 *
 * The "gross-mismatch wins when both would fire" precedence falls out naturally: a
 * mismatch requires a parse-bearing doc, and whenever that doc exists we decide
 * mismatch-vs-converged FIRST and never reach the drift branch. Drift is the residual
 * signal for loads whose docs carry no usable parsed gross yet a later edit rewrote
 * the money — the one case a mismatch compare can't see.
 */
export function evaluateLoad(facts: LoadFacts): VerifyFinding | null {
  if (!isAfterLegacyCutoff(facts.loadCreatedAt)) return null;
  if (isKnownVerifyFixtureLoadNumber(facts.loadNumber)) return null;
  // The Inbox is a work queue, not an archive audit. Once Billing says Paid,
  // every verify finding has zero actionable receivable exposure and belongs in
  // reporting, not a Today/Review lane. This gate covers the whole money family,
  // not only no-doc, so a stale parse cannot resurrect settled work.
  if (facts.invoiceStatus === "Paid") return null;
  // A split order shares one commercial rate confirmation and one customer
  // invoice. Emit order-level work on its primary load only; otherwise every
  // driver allocation would duplicate the same Billing decision.
  if (facts.isSplitOrder === true && facts.isPrimaryOrderLoad === false) return null;

  // no-doc is a POST-DELIVERY, PRE-INVOICE task. Before delivery the ratecon can
  // still arrive through the ordinary workflow; once Billing has created the
  // invoice, a missing file is document hygiene rather than a current billing
  // decision. isBilled is the shared lifecycle authority and handles imported
  // invoices whose invoiceNumber is null but status is Invoiced/Sent/Overdue.
  if (facts.documents.length === 0) {
    if (
      facts.loadStatus !== "Delivered" ||
      isBilled(facts.invoiceNumber, facts.invoiceStatus)
    ) {
      return null;
    }
    const fingerprint = `no-doc:${facts.loadId}`;
    return {
      checkType: "no-doc",
      reasoning:
        "No rate confirmation is attached. Add it before creating the invoice so Billing can verify the customer rate.",
      fingerprint,
      payload: {
        checkType: "no-doc",
        loadId: facts.loadId,
        ...(facts.orderId ? { orderId: facts.orderId } : {}),
        loadNumber: facts.loadNumber,
        brokerName: facts.customerName,
        fingerprint,
      },
    };
  }

  const doc = newestParseBearingDoc(facts.documents);
  if (doc != null && doc.parsedGrossCents != null) {
    // An independent text read explicitly disproved this claimed amount. Keep
    // the additive parse-unconfirmed review, but never compare or offer a money
    // write from a value the source itself did not corroborate. This is the
    // exact guard for identifier/date digits misread as a rate.
    if (doc.verifyGrossConfirmed === false) return null;
    // A parse-bearing doc exists → decide mismatch vs converged FIRST (gross-mismatch
    // precedence). Integer-cents equality (C-5).
    if (facts.currentGrossCents === doc.parsedGrossCents) {
      return null; // converged back to the doc — no mismatch, and drift is suppressed
    }
    const fingerprint = `gross-mismatch:${facts.loadId}:${facts.currentGrossCents}:${doc.parsedGrossCents}:${doc.id}`;
    return {
      checkType: "gross-mismatch",
      reasoning:
        `Rate on file (${formatUSD(facts.currentGrossCents)}) disagrees with the parsed ratecon ` +
        `(${formatUSD(doc.parsedGrossCents)})${doc.filename ? ` — ${doc.filename}` : ""}.`,
      fingerprint,
      payload: {
        checkType: "gross-mismatch",
        loadId: facts.loadId,
        ...(facts.orderId ? { orderId: facts.orderId } : {}),
        loadNumber: facts.loadNumber,
        brokerName: facts.customerName,
        fingerprint,
        currentGrossCents: facts.currentGrossCents,
        docGrossCents: doc.parsedGrossCents,
        docFilename: doc.filename,
        docId: doc.id,
        docDate: new Date(doc.createdAt).toISOString(),
      },
    };
  }

  // Splitting an order deliberately rewrites per-driver allocations after the
  // shared source document. With no trustworthy parsed order gross to compare,
  // that allocation movement is not evidence that Billing changed improperly.
  if (facts.isSplitOrder === true) return null;

  // No parse-bearing doc → gross-mismatch can't apply. Check post-doc-drift: a
  // money-edit that moved grossRate/driverPay AFTER the newest document's createdAt.
  const anchor = newestDocDate(facts.documents);
  if (anchor == null) return null; // no doc timestamps (shouldn't happen — documents.length>0)

  let latestDrift: { at: Date; fields: DriftFields } | null = null;
  for (const audit of facts.audits) {
    const at = new Date(audit.createdAt);
    if (at.getTime() <= anchor.getTime()) continue; // edit predates/ties the doc — not drift
    const fields = parseDriftFields(audit.changes);
    if (!driftFieldsChanged(fields)) continue; // no grossRate/driverPay move (or unparseable)
    if (latestDrift == null || at.getTime() > latestDrift.at.getTime()) {
      latestDrift = { at, fields };
    }
  }
  if (latestDrift == null) return null;

  const drift = driftPayloadFields(latestDrift.fields);
  const fingerprint =
    `post-doc-drift:${facts.loadId}:${latestDrift.at.toISOString()}:` +
    drift.map((d) => `${d.field}=${d.beforeCents}->${d.afterCents}`).join(",");
  return {
    checkType: "post-doc-drift",
    reasoning:
      `A money edit changed ${drift.map((d) => d.field).join(" & ")} AFTER the document on file — ` +
      `the rate was rewritten without a supporting doc. Review the change.`,
    fingerprint,
    payload: {
      checkType: "post-doc-drift",
      loadId: facts.loadId,
      ...(facts.orderId ? { orderId: facts.orderId } : {}),
      loadNumber: facts.loadNumber,
      brokerName: facts.customerName,
      fingerprint,
      drift,
      editedAt: latestDrift.at.toISOString(),
      newestDocDate: anchor.toISOString(),
    },
  };
}

/** Flatten a DriftFields into the payload's display list (only the fields that moved). */
function driftPayloadFields(
  fields: DriftFields
): { field: string; beforeCents: number | null; afterCents: number | null }[] {
  const out: { field: string; beforeCents: number | null; afterCents: number | null }[] = [];
  for (const field of ["grossRate", "driverPay"] as const) {
    const d = fields[field];
    if (d && d.before !== d.after) out.push({ field, beforeCents: d.before, afterCents: d.after });
  }
  return out;
}

/**
 * ALL of a load's live verify findings (v1.1 + v1.2). The MONEY family (evaluateLoad)
 * yields at most one finding; the VIN + route identity checks AND the v1.2
 * parse-unconfirmed check are ADDITIVE and can each fire ALONGSIDE it. All ADDITIVE
 * checks compare against the SAME newest-parse-bearing doc the gross check uses
 * (re-using newestParseBearingDoc — no forked doc-selection), and all are gated by the
 * legacy cutoff via evaluateLoad's own gate mirrored here. Returns [] for a pre-cutoff
 * load. run.ts + decide.ts consume THIS (keyed by (loadId, checkType)); a single load
 * can now carry multiple open cards.
 */
export function evaluateLoadFindings(facts: LoadFacts): VerifyFinding[] {
  if (isKnownVerifyFixtureLoadNumber(facts.loadNumber)) return [];
  if (facts.invoiceStatus === "Paid") return [];
  if (facts.isSplitOrder === true && facts.isPrimaryOrderLoad === false) return [];
  const out: VerifyFinding[] = [];
  const money = evaluateLoad(facts);
  if (money) out.push(money);

  // Additive checks: same legacy exemption as the money family, and all need the
  // newest parse-bearing doc as the document comparand.
  if (!isAfterLegacyCutoff(facts.loadCreatedAt)) return out;
  const doc = newestParseBearingDoc(facts.documents);
  if (doc == null) return out; // no parse snapshot to compare identity against

  const vin = evaluateVinMismatch(facts, doc);
  if (vin) out.push(vin);
  const route = evaluateRouteMismatch(facts, doc);
  if (route) out.push(route);
  const parseUnconfirmed = evaluateParseUnconfirmed(facts, doc);
  if (parseUnconfirmed) out.push(parseUnconfirmed);
  return out;
}
