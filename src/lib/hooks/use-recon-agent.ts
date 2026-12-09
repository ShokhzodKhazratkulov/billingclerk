"use client";

/**
 * THE RECON EVIDENCE EXCEPTION QUEUE'S CLIENT SURFACE (R12), trimmed to exactly
 * that by R11.
 *
 * This module used to carry the whole legacy Recon tab: `AgentAction`-shaped card
 * types, `parseReconPayload` over an `AgentAction.payload` STRING, and the
 * decide / bulk-dismiss / accuracy mutations that called
 * `/api/recon-agent/:id/decide`, `/api/agent-actions/bulk-dismiss` and
 * `/api/recon-agent/accuracy`. Every one of those routes is deleted, and every
 * one of those decisions now runs through `POST /api/inbox/items/:id/actions`
 * with the executor's guards behind it (R7).
 *
 * What is left is the surface `/decisions/evidence` actually renders: the paginated
 * exception queue and two deep links. Keeping the dead exports "just in case"
 * would have left a client module offering mutations whose endpoints 404 —
 * DEFECT_LOG C-2 in its purest form, a button drawn for an authority that does
 * not exist.
 *
 * ZERO SERVER IMPORTS BY LAW (C-8): every type here is a hand-mirrored plain
 * shape, and the SERVER re-validates each one.
 */
import { useInfiniteQuery } from "@tanstack/react-query";
import { requestJson } from "@/lib/hooks/request-json";

/**
 * The agent namespace an inbox card carries for recon.
 *
 * RE-EXPORTED, NOT RE-DECLARED (adversarial panel, INFO). The first cut spelled
 * the literal `"recon"` a second time here "per this module's C-8 rule" — but
 * that rule forbids importing a module that transitively reaches
 * `db`/`with-org`/`pg`, and `recon-agent/constants.ts` is PURE ON PURPOSE (its
 * own header says so; its only `match` import is `import type`, erased at
 * compile time). So the C-8-safe direction is available, and taking it removes a
 * second source of truth for a string that is an INDEX COLUMN in
 * `InboxItem_open_dedupe_unique` — if the two copies ever drifted, this surface
 * would filter on a namespace nothing writes and simply render empty.
 */
export { RECON_SOURCE_AGENT } from "@/lib/recon-agent/constants";

/** The billing-page deep link (the recon surface's "go to the money" escape). */
export function reconBillingHref(): string {
  return "/billing";
}

// ── Evidence exception queue (R12 — /decisions/evidence) ─────────────────────────────────

export const reconEvidenceKey = ["recon-evidence"] as const;

/** The evidence-queue status vocabulary (mirrors evidence-queue.ts EVIDENCE_QUEUE_STATUSES
 *  — duplicated as a plain array per this module's C-8 rule; the SERVER re-validates).
 *  "expired" (adversarial-review finding 1) is a needs-review card the nightly sweep aged
 *  out with NO human ever deciding on it — distinct from "needs_review" (still open). */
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

/** One unified exception-queue row as GET /api/recon-agent/evidence returns it (mirrors
 *  evidence-queue.ts's EvidenceQueueRow — client-safe). Money is integer cents; `sender`/
 *  `subject` are populated ONLY for kind:"needs_review" rows — see that file's header for
 *  why an "evidence" row can never fabricate them. `hasOriginal` (finding 2) gates whether
 *  an "Open original" link is safe to render — a bridge-created (GmailMessage-entity) card
 *  has none and would 404 if the link rendered unconditionally. */
export interface EvidenceQueueRow {
  id: string;
  kind: "evidence" | "needs_review";
  receivedAt: string;
  sender: string | null;
  subject: string | null;
  payerLabel: string | null;
  claimedRef: string | null;
  amountCents: number | null;
  parsedBy: string | null;
  evidenceDate: string | null;
  datePlausibility: "plausible" | "implausible" | "absent";
  status: EvidenceQueueStatus;
  method: string | null;
  matchedFinancialsId: string | null;
  billingHref: string | null;
  emailHref: string | null;
  originalHref: string | null;
  linkedLoadNumber: string | null;
  agentActionId: string | null;
  hasOriginal: boolean;
}

export interface EvidenceQueueFilters {
  status?: EvidenceQueueStatus;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
}

/** GET /api/recon-agent/evidence's envelope shape — `total` is the REAL filtered count
 *  (see evidence-queue.ts), never `rows.length`. `truncated` (finding 7) is true when the
 *  server's UNIFIED_FETCH_CAP was hit — `total`/pagination past that point is a known,
 *  surfaced undercount rather than a silent one. */
export interface EvidenceQueueResponse {
  rows: EvidenceQueueRow[];
  total: number;
  nextCursor: number | null;
  hasMore: boolean;
  truncated: boolean;
}

function evidenceQueueUrl(filters: EvidenceQueueFilters, cursor: number | null): string {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.search) params.set("search", filters.search);
  if (filters.dateFrom) params.set("dateFrom", filters.dateFrom);
  if (filters.dateTo) params.set("dateTo", filters.dateTo);
  if (filters.limit) params.set("limit", String(filters.limit));
  if (cursor !== null) params.set("cursor", String(cursor));
  const qs = params.toString();
  return `/api/recon-agent/evidence${qs ? `?${qs}` : ""}`;
}

/**
 * useReconEvidence — GET /api/recon-agent/evidence, the R12 exception queue. A filter
 * change produces a NEW query key (the whole `filters` object, same pattern as
 * use-needs-attention's `useAttentionList`), so switching filters always starts a fresh
 * "page one" traversal; "Load more" accumulates pages via `fetchNextPage` within one
 * filter state. C-4: no server list is ever copied into `useState` — every page lives in
 * the query cache and the component derives its render model straight from `data.pages`.
 */
export function useReconEvidence(filters: EvidenceQueueFilters = {}) {
  return useInfiniteQuery<EvidenceQueueResponse>({
    queryKey: [...reconEvidenceKey, filters],
    queryFn: ({ pageParam }) =>
      requestJson<EvidenceQueueResponse>(evidenceQueueUrl(filters, pageParam as number | null)),
    initialPageParam: null as number | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: 15_000,
  });
}


// ── Deep links ───────────────────────────────────────────────────────────────────────

/** The "Open original" href for a needs-review card. The card id is the ONLY input —
 *  never a client fileKey (IDOR class, audit #1); the server resolves WHICH document.
 *
 *  R11 repointed the path from `/api/recon-agent/actions/:id/document`: the id is an
 *  `InboxItem` id now, not an `AgentAction` id, so the old path would have 404'd on a
 *  card that exists. */
export function reconOpenOriginalHref(cardId: string): string {
  return `/api/recon-agent/items/${encodeURIComponent(cardId)}/document`;
}

/** The billing-page deep link filtered to a matched load number (the loads list reads ?q=
 *  via useUrlState and filters by loadNumber). */
export function reconLoadHref(loadNumber: string): string {
  return `/billing?q=${encodeURIComponent(loadNumber)}`;
}
