/**
 * THE WIRE SHAPE of the money-ranked inbox list, plus the filter vocabulary the
 * page, the hook and the route all spell the same way.
 *
 * ZERO SERVER IMPORTS BY LAW (DEFECT_LOG C-8), exactly like `./contract.ts`:
 * `"use client"` components import from here, so a single transitive import of
 * `db` / `with-org` / `pg` / `server-only` would break `npm run build` with
 * "Can't resolve 'dns'" while `tsc` and `vitest` both stay green. This file may
 * import nothing but `./contract.ts` (itself zero-server) and types.
 */
import { PRIORITY_TIERS, type InboxPriorityTier } from "./contract";
import type { InboxIntelligence } from "./intelligence-contract";

// ---------------------------------------------------------------------------
// Exposure vocabulary (docs/INBOX_CONTRACT.md §4)
// ---------------------------------------------------------------------------

/**
 * `InboxItem.exposureBasis`'s closed vocabulary, verbatim from the schema
 * comment. `"sum"` is declared but UNUSED at R4: no producer yet mints an item
 * whose exposure spans several invoices, and inventing a sum here would be the
 * customer-wide aggregate §4 explicitly forbids. It stays in the list because
 * the column's vocabulary is the contract's, not this release's.
 */
export const EXPOSURE_BASES = ["invoice", "evidence", "sum", "estimate", "none"] as const;
export type ExposureBasis = (typeof EXPOSURE_BASES)[number];

export function isExposureBasis(value: string): value is ExposureBasis {
  return (EXPOSURE_BASES as readonly string[]).includes(value);
}

/**
 * The sentence shown next to an UNPRICED card — §4: the read path surfaces the
 * unpriced band "with its own count", and a count without a reason is a number
 * nobody can act on. Keyed by the basis actually STORED on the row, so the
 * explanation is the audit trail rather than a guess made at render time.
 */
export const UNPRICED_REASON: Record<ExposureBasis, string> = {
  none: "No invoice or payment amount could be resolved for this card.",
  evidence: "The payment evidence carries no amount.",
  invoice: "The invoice resolved but carried no usable gross.",
  estimate: "The invoice estimate could not be completed.",
  sum: "The multi-invoice total could not be completed.",
};

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

/**
 * `open` = the work; `activity` = what has already been settled. Two views, not
 * five: every extra tab is a place work can hide (the 88-card queue's lesson).
 */
export const INBOX_VIEWS = ["open", "activity"] as const;
export type InboxView = (typeof INBOX_VIEWS)[number];

/**
 * The LARGEST page `listInboxItems` will ever return.
 *
 * It lives in this zero-server module because two very different consumers need
 * it and neither may import the other: the read path CLAMPS to it, and
 * `allowed-actions.ts` DERIVES its dry-run budget from it (so the budget
 * provably covers the biggest page rather than claiming to). A second copy is
 * how the two silently disagree and the tail of a page loses its buttons.
 */
export const INBOX_LIST_MAX_PAGE_SIZE = 100;

export interface InboxListFilters {
  view?: InboxView;
  kind?: string;
  sourceAgent?: string;
  /** Free text over reasonCode / kind / entityId. */
  q?: string;
}

/** Every optional key present, defaults applied — one canonical object so a
 *  React Query key, a filter hash and a query string cannot disagree. */
export interface CanonicalInboxFilters {
  view: InboxView;
  kind: string | null;
  sourceAgent: string | null;
  q: string | null;
}

export function canonicalInboxFilters(filters: InboxListFilters | undefined): CanonicalInboxFilters {
  const q = filters?.q?.trim();
  return {
    view: filters?.view ?? "open",
    kind: nonEmpty(filters?.kind),
    sourceAgent: nonEmpty(filters?.sourceAgent),
    q: q !== undefined && q.length > 0 ? q : null,
  };
}

/** The query string the client sends. Absent keys are OMITTED, never sent as
 *  `?kind=` — the route reads a present-but-empty value as absent anyway, but
 *  emitting it would make two identical filter sets produce two cache keys. */
export function inboxListSearchParams(
  filters: CanonicalInboxFilters,
  cursor?: string | null,
  limit?: number
): URLSearchParams {
  const params = new URLSearchParams();
  params.set("view", filters.view);
  if (filters.kind !== null) params.set("kind", filters.kind);
  if (filters.sourceAgent !== null) params.set("sourceAgent", filters.sourceAgent);
  if (filters.q !== null) params.set("q", filters.q);
  if (cursor != null && cursor.length > 0) params.set("cursor", cursor);
  if (limit !== undefined) params.set("limit", String(limit));
  return params;
}

// ---------------------------------------------------------------------------
// The envelope
// ---------------------------------------------------------------------------

/** One card, as the wire carries it. Dates are ISO strings — this module never
 *  hands a `Date` across the boundary. */
export interface InboxListItem {
  id: string;
  kind: string;
  reasonCode: string;
  sourceAgent: string;
  sourceType: string;
  entityType: string;
  entityId: string;
  state: string;
  executionState: string;
  /**
   * THE CAS PAIR the operator's decision is pinned to. Both are lifted straight
   * into the action request body, and the executor's claim statement compares
   * them against the live row — so a card that changed between this render and
   * the click is a 409, not a silent overwrite of somebody else's world.
   *
   * They are on the LIST row, not only on a detail fetch, because R7 draws
   * action buttons on the list. A button that had to guess its own CAS pair
   * would either send a stale one (always 409) or omit it (no CAS at all).
   */
  version: number;
  sourceFingerprint: string;
  proposedActionKey: string | null;
  proposedBy: string;
  reopenedCount: number;
  businessDueAt: string | null;
  slaDueAt: string | null;
  /** Current, CAS-bound model judgment. `null` includes malformed and stale
   * persisted JSON. The recommended action is already intersected with this
   * viewer's live `allowedActions` on the server. */
  intelligence: InboxIntelligence | null;
  priorityTier: InboxPriorityTier | "Unknown";
  priorityRank: number;
  priorityAt: string;
  firstSeenAt: string;
  /** Integer cents, or NULL = "no exposure is derivable" (never 0 for unknown). */
  exposureCents: number | null;
  /** 0 = priced, 1 = unpriced. Materialised so the sort index carries it. */
  exposureBand: number;
  exposureBasis: ExposureBasis;
  exposureAt: string | null;
  customerId: string | null;
  loadId: string | null;
  financialsId: string | null;
  evidenceId: string | null;
  blockedReason: string | null;
  /** Exact, server-derived navigation targets for the records that support the
   * finding. These are links, never action authority. Missing provenance stays
   * missing rather than degrading to a broad page or guessed search. */
  sourceLinks: InboxSourceLink[];
  /**
   * The action ids this card may offer THIS operator, right now — computed on
   * the SERVER (`src/lib/inbox/allowed-actions.ts`) from the card's kind and
   * state, the LIVE membership row, and a read-only precondition dry-run.
   *
   * The client renders exactly this and nothing else. It is not the gate (the
   * executor re-checks all of it inside the effect transaction); it is how the
   * surface avoids drawing a control the server would refuse, which is
   * DEFECT_LOG C-2's shape. An EMPTY array is a real, meaningful answer: this
   * card has nothing you can do about it from here.
   */
  allowedActions: string[];
}

export type InboxSourceLinkKind = "billing" | "email" | "document";

export interface InboxSourceLink {
  kind: InboxSourceLinkKind;
  label: string;
  href: string;
}

/** One row of the truthful envelope's band breakdown (§4: "N items we could not
 *  price" is a truthful envelope; hiding them is not). */
export interface InboxBandSummary {
  band: number;
  count: number;
}

/**
 * A same-basis exposure subtotal. These rows are deliberately NOT wrapped in a
 * grand total: invoice balance, payment evidence, and estimate are different
 * claims about money and adding them produces a number with no business meaning.
 */
export interface InboxExposureSummary {
  basis: ExposureBasis;
  count: number;
  /** Integer cents summed only among rows carrying this exact basis. */
  exposureCents: number;
}

export interface InboxListEnvelope {
  /** The instant the FIRST page of this traversal fixed. Every later page and
   *  every total in this envelope is bounded by it. */
  asOf: string;
  items: InboxListItem[];
  nextCursor: string | null;
  /** Total rows matching the SAME filters as `items` (C-1: a total computed
   *  under a different predicate than the page is a lie about the page). */
  totalCount: number;
  /** Same-basis subtotals under the SAME filters/asOf as the page. Never sum them. */
  exposureGroups: InboxExposureSummary[];
  bands: InboxBandSummary[];
}

// ---------------------------------------------------------------------------
// Pipeline health (the read-path dead-man)
// ---------------------------------------------------------------------------

/**
 * `unknown` — no closed observation window exists at all (no signal writer has
 *   ever run for this org, which is precisely the 2026-08-11 shape: the intake
 *   was dead and nothing said so).
 * `stale`  — the newest closed window ended more than the lag ceiling ago.
 * `ok`     — a window closed recently.
 *
 * `unknown` and `stale` BOTH block: the banner's claim is "counts and dollars
 * below may be stale", and that is equally true either way.
 */
export type PipelineHealthStatus = "unknown" | "stale" | "ok";

export interface PipelineHealth {
  status: PipelineHealthStatus;
  /** ISO instant the newest CLOSED observation window ended; null when none. */
  lastClosedAt: string | null;
  /** Hours between `lastClosedAt` and `asOf`; null when there is no window. */
  lagHours: number | null;
  /** The ceiling this verdict was computed against, so the banner can name it. */
  maxLagHours: number;
  asOf: string;
  /**
   * R8 — the closure verifier's own last-run + mode, surfaced on the SAME
   * dead-man banner rather than a second strip (docs/INBOX_CONTRACT.md §7's
   * "the first run is REPORT-ONLY" gate is an owner-visible fact, not a log
   * line nobody reads). `mode` mirrors `inbox.closure_verifier_mode`'s own
   * fail-closed default: a config outage or a never-run pipeline both read as
   * `"report"`, never silently as `"enforce"`.
   */
  closureVerifier: {
    mode: "report" | "enforce";
    /** ISO instant of the newest `closure_verify` InboxSignal bucket this org
     *  has, or null when the verifier has never run for this org at all. */
    lastRunAt: string | null;
  };
}

export function isPipelineHealthBlocking(health: PipelineHealth): boolean {
  return health.status !== "ok";
}

// ---------------------------------------------------------------------------
// Small shared helpers
// ---------------------------------------------------------------------------

/** A stored tier outside the closed vocabulary renders as `"Unknown"` rather
 *  than being coerced into a real tier — a corrupt rank must not masquerade as
 *  a deliberate priority (C-24: a closed vocabulary that silently absorbs a
 *  stranger stops being closed). */
export function toPriorityTier(value: string): InboxPriorityTier | "Unknown" {
  return (PRIORITY_TIERS as readonly string[]).includes(value)
    ? (value as InboxPriorityTier)
    : "Unknown";
}

function nonEmpty(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : null;
}
