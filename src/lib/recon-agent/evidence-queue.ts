/**
 * Reconciliation agent — the R12 evidence EXCEPTION QUEUE read (the human surface the
 * pipeline never had: GET /api/recon-agent/evidence existed with a docstring promising
 * "the future tab (REC-2)" and zero callers; this is that tab's data layer).
 *
 * UNIFIES two real, stored sources into one row shape — there is no third table:
 *   (a) PaymentEvidence — money the pipeline actually EXTRACTED (a payer name, a claimed
 *       ref, sometimes an amount) but has not yet resolved to "matched" or "consumed".
 *   (b) `recon_needs_review` AgentAction cards (agent="reconciliation", entityType
 *       "Document" | "GmailMessage") — a collected email the COLLECTION-FIRST invariant
 *       (Gmail message intake) surfaced because extraction found NOTHING. These carry NO
 *       PaymentEvidence row at all; they are the zero-yield half of the exception surface.
 *
 * ADVERSARIAL-REVIEW FIX (finding 1, HIGH): the first cut only read needs-review cards
 * with status="Proposed" (still open). A live measurement found 167 cards that
 * AUTO-EXPIRED (RECON_STATUS_EXPIRED, decidedBy NULL — the nightly sweep aged them out
 * with no human ever deciding), whose domains were the SAME payers the $23,700 audit
 * finding named — i.e. exactly the class this surface exists to catch, and it was
 * unreachable. An expired-unreviewed card IS an exception; the default (no status filter)
 * view now reads BOTH "Proposed" and "Expired" needs-review cards, and "expired" is a
 * first-class filter value (`EVIDENCE_QUEUE_STATUSES`) distinct from "needs_review" (still
 * open) so a human can tell "still pending" from "the sweep already lost this one" apart.
 *
 * HONEST GAP, stated rather than papered over: PaymentEvidence has no `from`/`subject`
 * columns (verified against schema.prisma — the poller stamps only provenance verdicts
 * onto `rawExtract`, never sender/subject), so `sender`/`subject` are populated ONLY for
 * needs-review rows (whose AgentAction.payload carries them). An evidence-sourced row
 * shows `sender: null, subject: null` rather than a fabricated value — never guess.
 *
 * PAGINATION, stated rather than hidden: this unifies two Prisma queries in application
 * code (an offset cursor over the merged, sorted array), not one server-side SQL cursor —
 * there is no shared table to ORDER BY/LIMIT across. Both source fetches are bounded by
 * UNIFIED_FETCH_CAP; live volume today (measured 2026-08-18) is 78 PaymentEvidence rows
 * and 223+167=390-ish recon_needs_review cards for the only populated org — still well
 * under the cap. `total` is always the REAL filtered count (a DB `count()` for the
 * PaymentEvidence side, a filtered-length count for the needs-review side), never
 * `rows.length` — no silent truncation; `truncated` (finding 7) is set true whenever
 * either source's fetch hits the cap, so `total`/pagination disagreeing with what the
 * cap actually returned is a VISIBLE fact, not a silent undercount.
 *
 * OFFSET-CURSOR LIMITATION (finding 8, stated not hidden): the cursor is a plain integer
 * offset into a re-computed, re-sorted unified list on EVERY fetch — not a keyset cursor
 * over a frozen ordering. If a row is inserted/resolved/decided between two "Load more"
 * fetches, the sort order can shift enough that a later page skips or repeats a row (the
 * repeat is visually deduped client-side — see evidence-queue-table.tsx's `dedupeById` —
 * but a skip is NOT recoverable without a fresh fetch). A real keyset cursor (stable ORDER
 * BY a monotonic tuple, WHERE-past-the-cursor instead of OFFSET) would fix this properly;
 * it is DEFERRED — this queue's realistic volume (dozens of rows moving per day, see the
 * header above) makes the risk small and a page reload always self-heals it.
 *
 * SORT (the default "exceptions first" view, per the R12 spec): unresolved/needs-review/
 * expired rows rank ahead of resolved ones; within the exception bucket, larger amounts
 * rank first (the $23,700 finding was large-dollar and old; note needs_review/expired
 * rows always have a null amount, so they rank behind any exception with a real one),
 * ties broken by OLDER first (a stale exception is more urgent than a fresh one).
 *
 * SERVER-ONLY (C-8): withOrg/db. Never import from a "use client" file.
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import type { OrgSession } from "@/lib/require-auth";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import {
  resolveViewableGmailSources,
  type GmailSourcePointer,
} from "@/lib/gmail/verified-document-source";
import {
  assessEvidenceDate,
  rawExtractHasImplausibleDate,
} from "@/lib/recon-agent/date-plausibility";
import {
  EVIDENCE_STATUS,
  RECON_SOURCE_AGENT,
  RECON_NEEDS_REVIEW_ACTION,
} from "@/lib/recon-agent/constants";
import { reviewExceptionVisibilityWhere } from "@/lib/recon-agent/evidence-visibility";

/** PaymentEvidence.status values (see constants.ts EVIDENCE_STATUS) plus the two synthetic
 *  needs-review buckets: "needs_review" (still open, status="Proposed") and "expired"
 *  (auto-expired, never decided by a human — finding 1). The ONE status vocabulary this
 *  whole exception queue (route, hook, UI) filters against. */
export const EVIDENCE_QUEUE_STATUSES = [
  "matched",
  "unmatched",
  "held",
  "consumed",
  "not_billing",
  "source_unavailable",
  "needs_review",
  "expired",
] as const;
export type EvidenceQueueStatus = (typeof EVIDENCE_QUEUE_STATUSES)[number];

const RESOLVED_STATUSES = new Set<EvidenceQueueStatus>([
  "matched",
  "consumed",
  "not_billing",
  "source_unavailable",
]);
/** The two needs-review-sourced synthetic statuses — routes ALL PaymentEvidence-side
 *  querying off, and the AgentAction-side querying on. */
const NEEDS_REVIEW_STATUSES = new Set<EvidenceQueueStatus>(["needs_review", "expired"]);

export interface EvidenceQueueRow {
  /** "ev:<PaymentEvidence.id>" | "nr:<AgentAction.id>" — unique across both sources. */
  id: string;
  kind: "evidence" | "needs_review";
  receivedAt: string; // ISO — PaymentEvidence.createdAt | AgentAction.createdAt
  /** Populated ONLY for needs_review/expired rows (see module header — evidence rows
   *  never carry a stored sender/subject). */
  sender: string | null;
  subject: string | null;
  /** The raw payer name off the remittance, or null when nothing was extracted
   *  (needs_review/expired rows, and evidence rows the adapters left blank). */
  payerLabel: string | null;
  claimedRef: string | null;
  /** Integer cents, or null meaning "none extracted" — NEVER 0 for unknown (C-5). */
  amountCents: number | null;
  /** Extractor identity and date-quality verdict are first-class review facts,
   * not buried in raw JSON. */
  parsedBy: string | null;
  evidenceDate: string | null;
  datePlausibility: "plausible" | "implausible" | "absent";
  status: EvidenceQueueStatus;
  /** PaymentEvidence.method ("manual-paste" | "email" | "email-attachment"), or "email"
   *  for a needs_review/expired row (every needs-review card is poller-sourced). */
  method: string | null;
  matchedFinancialsId: string | null;
  /** Exact deep links resolved under this org. A null is an honest provenance
   * gap, never a fallback to a broad search page. */
  billingHref: string | null;
  emailHref: string | null;
  originalHref: string | null;
  /** Resolved via Financials -> Load for the current PAGE only (bounded, cheap). Present
   *  only when matchedFinancialsId resolves inside this tenant. */
  linkedLoadNumber: string | null;
  /** needs_review/expired rows only — the AgentAction id, so the client can build the
   *  "Open original" href via the existing reconOpenOriginalHref (use-recon-agent.ts).
   *  Null for evidence rows (no card correlation is attempted — see module header). */
  agentActionId: string | null;
  /** ADVERSARIAL-REVIEW FIX (finding 2, MED): whether an "Open original" link actually
   *  resolves to a real archived document, so the UI can gate the link instead of
   *  rendering it unconditionally. Evidence rows: true iff PaymentEvidence.sourceDocumentId
   *  resolves to a real org-owned Document. needs_review/expired rows: true iff the card's
   *  payload documentId, or an evidence-linked sourceDocumentId, resolves to a real
   *  org-owned Document (batched — never one query per row). A bridge-created
   *  (recon-bridge.ts, entityType "GmailMessage") exhausted-retry card has NEITHER —
   *  false, and the link must not render (it 404s: no local archive exists for those). */
  hasOriginal: boolean;
}

export interface EvidenceQueueFilters {
  status?: EvidenceQueueStatus;
  /** Case-insensitive substring match against sender/subject/payerLabel/claimedRef. */
  search?: string;
  /** "YYYY-MM-DD", inclusive, compared against receivedAt's UTC calendar day. */
  dateFrom?: string;
  dateTo?: string;
  /** Offset into the sorted unified list (see module header — an application-level
   *  cursor, not a DB one). Absent/invalid → 0. */
  cursor?: number;
  limit?: number;
}

export interface EvidenceQueueResult {
  rows: EvidenceQueueRow[];
  /** The REAL filtered count across BOTH sources — never rows.length. */
  total: number;
  nextCursor: number | null;
  hasMore: boolean;
  /** ADVERSARIAL-REVIEW FIX (finding 7, LOW): true when either source's fetch hit
   *  UNIFIED_FETCH_CAP — `total`/pagination past this point is a known undercount, not a
   *  silent one. The UI renders a "narrow your filters" banner when this is true. */
  truncated: boolean;
}

export const EVIDENCE_QUEUE_DEFAULT_LIMIT = 50;
export const EVIDENCE_QUEUE_MAX_LIMIT = 200;
/** Generous vs. measured live volume (see module header) — a bounded bulwark against an
 *  unbounded in-memory sort. A hit sets `truncated` on the response (finding 7) AND fires
 *  captureError — never a silent undercount. */
const UNIFIED_FETCH_CAP = 5000;

/** Exported for the pure-logic unit test (evidence-queue.test.ts) — no DB required. */
export function dayStartUTC(day: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}
export function dayEndExclusiveUTC(day: string): Date | null {
  const start = dayStartUTC(day);
  if (!start) return null;
  return new Date(start.getTime() + 86_400_000);
}

/** Priority bucket for the default "exceptions first" ranking — 0 sorts ahead of 1.
 *  Exported for the unit test. */
export function exceptionBucket(status: EvidenceQueueStatus): 0 | 1 {
  return RESOLVED_STATUSES.has(status) ? 1 : 0;
}

/** The unified row sort: exception bucket, then amount DESC, then OLDER first on a tie —
 *  see the module header for the reasoning. Exported for the unit test. */
export function compareRows(a: EvidenceQueueRow, b: EvidenceQueueRow): number {
  const bucketDiff = exceptionBucket(a.status) - exceptionBucket(b.status);
  if (bucketDiff !== 0) return bucketDiff;
  const aAmt = a.amountCents ?? -1; // null ("none extracted") sorts after any real amount
  const bAmt = b.amountCents ?? -1;
  if (aAmt !== bAmt) return bAmt - aAmt; // amount DESC
  // Tie (including both null) — OLDER first (a longer-standing exception is more urgent).
  return new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime();
}

interface NeedsReviewPayloadShape {
  from?: unknown;
  subject?: unknown;
  documentId?: unknown;
  evidenceId?: unknown;
  gmailConnectionId?: unknown;
  gmailMessageId?: unknown;
  gmailThreadId?: unknown;
}

interface GmailSourceShape {
  gmailConnectionId?: unknown;
  gmailMessageId?: unknown;
  gmailThreadId?: unknown;
}

function gmailSourceOf(raw: unknown): GmailSourcePointer | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as GmailSourceShape;
  return typeof value.gmailConnectionId === "string" && value.gmailConnectionId.length > 0 &&
    typeof value.gmailMessageId === "string" && value.gmailMessageId.length > 0 &&
    typeof value.gmailThreadId === "string" && value.gmailThreadId.length > 0
    ? {
        connectionId: value.gmailConnectionId,
        messageId: value.gmailMessageId,
        threadId: value.gmailThreadId,
      }
    : null;
}

function parseNeedsReviewPayload(raw: unknown): {
  from: string | null;
  subject: string | null;
  documentId: string | null;
  evidenceId: string | null;
  gmailSource: GmailSourcePointer | null;
} {
  // R11: `InboxItem.proposedArgs` is real JSONB, so there is no string to parse
  // and no throw to survive — only a shape to check.
  if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as NeedsReviewPayloadShape;
    return {
      from: typeof obj.from === "string" ? obj.from : null,
      subject: typeof obj.subject === "string" ? obj.subject : null,
      documentId: typeof obj.documentId === "string" && obj.documentId ? obj.documentId : null,
      evidenceId: typeof obj.evidenceId === "string" && obj.evidenceId ? obj.evidenceId : null,
      gmailSource: gmailSourceOf(obj),
    };
  }
  return {
    from: null,
    subject: null,
    documentId: null,
    evidenceId: null,
    gmailSource: null,
  };
}

/** Exported for the unit test. */
export function matchesSearch(needle: string, ...haystacks: (string | null)[]): boolean {
  const n = needle.toLowerCase();
  return haystacks.some((h) => h != null && h.toLowerCase().includes(n));
}

/**
 * The unified, filtered, sorted, paginated exception queue for one org. Thin enough for
 * the route to call directly; every real predicate/sort/cap decision lives here (not the
 * route) so a route test would notice a wrong answer.
 */
export async function getEvidenceQueue(
  orgId: string,
  filters: EvidenceQueueFilters,
  actor: OrgSession | null = null
): Promise<EvidenceQueueResult> {
  const limit = Math.min(Math.max(1, filters.limit ?? EVIDENCE_QUEUE_DEFAULT_LIMIT), EVIDENCE_QUEUE_MAX_LIMIT);
  const cursor = Number.isInteger(filters.cursor) && (filters.cursor as number) >= 0 ? (filters.cursor as number) : 0;
  const search = filters.search?.trim() || null;
  const from = filters.dateFrom ? dayStartUTC(filters.dateFrom) : null;
  const to = filters.dateTo ? dayEndExclusiveUTC(filters.dateTo) : null;

  // finding 1: "expired" joins "needs_review" as a needs-review-SOURCED status — both
  // route PaymentEvidence querying OFF and AgentAction querying ON.
  const wantEvidence = filters.status === undefined || !NEEDS_REVIEW_STATUSES.has(filters.status);
  const wantNeedsReview = filters.status === undefined || NEEDS_REVIEW_STATUSES.has(filters.status);
  // Which AgentAction.status values to read: a specific filter narrows to exactly ONE
  // (Proposed for "needs_review", Expired for "expired"); the default view reads BOTH —
  // an expired-unreviewed card is still an exception (finding 1).
  // R11: the card is an `InboxItem`, so "open" is `state <> 'Resolved'` and
  // "expired" is `state = 'Resolved'`. Same two buckets the legacy
  // Proposed/Expired pair expressed; the default view still reads BOTH, because
  // an auto-closed unreviewed card is still an exception (finding 1).
  const needsReviewStateFilter: Prisma.InboxItemWhereInput =
    filters.status === "needs_review"
      ? { state: { not: "Resolved" } } // prisma-not-ok: InboxItem.state is NOT NULL
      : filters.status === "expired"
        ? { state: "Resolved" }
        : {};

  return withOrg(orgId, async (tx) => {
    const rows: EvidenceQueueRow[] = [];
    const gmailSourceByRowId = new Map<string, GmailSourcePointer>();
    const documentIdByRowId = new Map<string, string>();
    const existingDocumentIds = new Set<string>();
    let total = 0;
    let truncated = false;

    const resolveExistingDocuments = async (candidateIds: readonly string[]) => {
      const unresolved = [
        ...new Set(candidateIds.filter((id) => !existingDocumentIds.has(id))),
      ];
      if (unresolved.length === 0) return;
      const documents = await tx.document.findMany({
        where: { orgId, id: { in: unresolved } },
        select: { id: true },
      });
      for (const document of documents) existingDocumentIds.add(document.id);
    };

    if (wantEvidence) {
      const evidenceStatusFilter =
        filters.status && !NEEDS_REVIEW_STATUSES.has(filters.status)
          ? { status: filters.status }
          : filters.status === undefined
            ? {
                // "All" means current payment evidence. Human-classified
                // non-Billing rows remain available through their explicit
                // filter without polluting the daily review surface.
                status: {
                  in: [
                    EVIDENCE_STATUS.matched,
                    EVIDENCE_STATUS.unmatched,
                    EVIDENCE_STATUS.held,
                    EVIDENCE_STATUS.consumed,
                  ],
                },
              }
            : {};
      const where = {
        orgId,
        ...evidenceStatusFilter,
        ...(from || to
          ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } }
          : {}),
        ...(search
          ? {
              OR: [
                { payerLabel: { contains: search, mode: "insensitive" as const } },
                { claimedRef: { contains: search, mode: "insensitive" as const } },
              ],
            }
          : {}),
      };
      const [evCount, evRows] = await Promise.all([
        tx.paymentEvidence.count({ where }),
        tx.paymentEvidence.findMany({
          where,
          orderBy: { createdAt: "desc" },
          take: UNIFIED_FETCH_CAP,
          select: {
            id: true,
            payerLabel: true,
            claimedRef: true,
            amountCents: true,
            evidenceDate: true,
            rawExtract: true,
            parsedBy: true,
            status: true,
            method: true,
            matchedFinancialsId: true,
            sourceDocumentId: true,
            createdAt: true,
          },
        }),
      ]);
      total += evCount;
      if (evRows.length >= UNIFIED_FETCH_CAP) {
        truncated = true;
        captureError(new Error("evidence-queue: PaymentEvidence fetch hit UNIFIED_FETCH_CAP"), {
          scope: "recon-agent.evidence-queue.cap",
          extra: { orgId, cap: UNIFIED_FETCH_CAP },
        });
      }
      await resolveExistingDocuments(
        evRows
          .map((row) => row.sourceDocumentId)
          .filter((id): id is string => id !== null)
      );
      for (const r of evRows) {
        const rowId = `ev:${r.id}`;
        const gmailSource = gmailSourceOf(r.rawExtract);
        if (gmailSource) gmailSourceByRowId.set(rowId, gmailSource);
        if (
          r.sourceDocumentId !== null &&
          existingDocumentIds.has(r.sourceDocumentId)
        ) {
          documentIdByRowId.set(rowId, r.sourceDocumentId);
        }
        const dateVerdict = assessEvidenceDate(r.evidenceDate, r.createdAt);
        const dateImplausible =
          rawExtractHasImplausibleDate(r.rawExtract) || dateVerdict?.status === "implausible";
        rows.push({
          id: rowId,
          kind: "evidence",
          receivedAt: r.createdAt.toISOString(),
          sender: null,
          subject: null,
          payerLabel: r.payerLabel || null,
          claimedRef: r.claimedRef || null,
          amountCents: r.amountCents,
          parsedBy: r.parsedBy,
          evidenceDate: r.evidenceDate?.toISOString() ?? null,
          datePlausibility: dateImplausible
            ? "implausible"
            : dateVerdict === null
              ? "absent"
              : "plausible",
          status: r.status as EvidenceQueueStatus,
          method: r.method,
          matchedFinancialsId: r.matchedFinancialsId,
          billingHref: null,
          emailHref: null,
          originalHref:
            r.sourceDocumentId !== null && existingDocumentIds.has(r.sourceDocumentId)
              ? `/api/recon-agent/evidence/${encodeURIComponent(r.id)}/document`
              : null,
          linkedLoadNumber: null,
          agentActionId: null,
          hasOriginal:
            r.sourceDocumentId !== null && existingDocumentIds.has(r.sourceDocumentId),
        });
      }
    }

    if (wantNeedsReview) {
      const nrRows = await tx.inboxItem.findMany({
        where: {
          orgId,
          sourceAgent: RECON_SOURCE_AGENT,
          kind: RECON_NEEDS_REVIEW_ACTION,
          ...needsReviewStateFilter,
          ...reviewExceptionVisibilityWhere,
          ...(from || to
            ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } }
            : {}),
        },
        orderBy: { createdAt: "desc" },
        take: UNIFIED_FETCH_CAP,
        select: { id: true, proposedArgs: true, createdAt: true, state: true },
      });
      if (nrRows.length >= UNIFIED_FETCH_CAP) {
        truncated = true;
        captureError(new Error("evidence-queue: recon_needs_review fetch hit UNIFIED_FETCH_CAP"), {
          scope: "recon-agent.evidence-queue.cap",
          extra: { orgId, cap: UNIFIED_FETCH_CAP },
        });
      }

      // finding 2: batch-resolve hasOriginal exactly like agent-actions/route.ts —
      // a direct payload.documentId wins; otherwise a payload.evidenceId is resolved
      // against PaymentEvidence.sourceDocumentId in ONE query (never per-row).
      const parsed = nrRows.map((r) => ({ row: r, ...parseNeedsReviewPayload(r.proposedArgs) }));
      const evidenceIdsToResolve = [...new Set(parsed.map((p) => p.evidenceId).filter((v): v is string => !!v))];
      const evidenceDocumentById = new Map<string, string>();
      if (evidenceIdsToResolve.length > 0) {
        const evRows = await tx.paymentEvidence.findMany({
          // A null pointer cannot resolve to an archived original.
          // prisma-not-ok: dropping NULLs is intentional here.
          where: { orgId, id: { in: evidenceIdsToResolve }, sourceDocumentId: { not: null } },
          select: { id: true, sourceDocumentId: true },
        });
        for (const evidence of evRows) {
          if (evidence.sourceDocumentId) {
            evidenceDocumentById.set(evidence.id, evidence.sourceDocumentId);
          }
        }
      }
      await resolveExistingDocuments([
        ...parsed.map((row) => row.documentId).filter((id): id is string => id !== null),
        ...evidenceDocumentById.values(),
      ]);

      let nrMatched = 0;
      for (const {
        row: r,
        from: sender,
        subject,
        documentId,
        evidenceId,
        gmailSource,
      } of parsed) {
        if (search && !matchesSearch(search, sender, subject)) continue;
        const rowId = `nr:${r.id}`;
        if (gmailSource) gmailSourceByRowId.set(rowId, gmailSource);
        nrMatched += 1;
        const evidenceDocumentId = evidenceId
          ? evidenceDocumentById.get(evidenceId) ?? null
          : null;
        const hasOriginal =
          (documentId !== null && existingDocumentIds.has(documentId)) ||
          (evidenceDocumentId !== null && existingDocumentIds.has(evidenceDocumentId));
        const resolvedDocumentId =
          documentId !== null && existingDocumentIds.has(documentId)
            ? documentId
            : evidenceDocumentId !== null && existingDocumentIds.has(evidenceDocumentId)
              ? evidenceDocumentId
              : null;
        if (resolvedDocumentId) documentIdByRowId.set(rowId, resolvedDocumentId);
        rows.push({
          id: rowId,
          kind: "needs_review",
          receivedAt: r.createdAt.toISOString(),
          sender,
          subject,
          payerLabel: null,
          claimedRef: null,
          amountCents: null,
          parsedBy: null,
          evidenceDate: null,
          datePlausibility: "absent",
          status: r.state === "Resolved" ? "expired" : "needs_review",
          method: "email",
          matchedFinancialsId: null,
          billingHref: null,
          emailHref: null,
          originalHref: hasOriginal
            ? `/api/recon-agent/items/${encodeURIComponent(r.id)}/document`
            : null,
          linkedLoadNumber: null,
          agentActionId: r.id,
          hasOriginal,
        });
      }
      total += nrMatched;
    }

    rows.sort(compareRows);
    const page = rows.slice(cursor, cursor + limit);

    // Resolve linked invoices for THIS PAGE only (bounded by `limit`, cheap).
    const finIds = [...new Set(page.map((r) => r.matchedFinancialsId).filter((v): v is string => !!v))];
    if (finIds.length > 0) {
      const fins = await tx.financials.findMany({
        where: { id: { in: finIds }, orgId },
        select: { id: true, load: { select: { id: true, loadNumber: true } } },
      });
      const byId = new Map(fins.map((f) => [f.id, f.load]));
      for (const r of page) {
        if (!r.matchedFinancialsId) continue;
        const load = byId.get(r.matchedFinancialsId);
        r.linkedLoadNumber = load?.loadNumber ?? null;
        r.billingHref = load
          ? `/billing?load=${encodeURIComponent(load.id)}`
          : null;
      }
    }

    // Provider navigation is proof + permission, never a JSON-display hint.
    // The shared resolver accepts either an exact archived-document proof or
    // the legacy ingestion receipt, then applies this reader's mailbox policy.
    const viewableGmailByRowId = await resolveViewableGmailSources(
      tx,
      actor?.orgId === orgId ? actor : null,
      page.map((row) => ({
        key: row.id,
        documentId: documentIdByRowId.get(row.id) ?? null,
        claimedSource: gmailSourceByRowId.get(row.id) ?? null,
      }))
    );
    for (const row of page) {
      const source = viewableGmailByRowId.get(row.id);
      if (!source) continue;
      row.emailHref =
        `/emails?account=${encodeURIComponent(source.connectionId)}` +
        `&thread_id=${encodeURIComponent(source.threadId)}`;
    }

    const nextCursor = cursor + page.length < rows.length ? cursor + page.length : null;
    return { rows: page, total, nextCursor, hasMore: nextCursor !== null, truncated };
  });
}
