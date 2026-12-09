/**
 * THE MONEY-RANKED READ MODEL — one page of the inbox plus a truthful envelope.
 *
 * SERVER-ONLY (C-8): reaches `withOrg` → `db` → `pg`. The wire shapes it returns
 * live in `./list-types.ts`, which has zero server imports, so the client tree
 * shares the vocabulary without dragging `pg` into the browser bundle.
 *
 * ------------------------------------------------------------------------
 * THE SORT, AND WHY IT IS SPELLED THIS WAY
 * ------------------------------------------------------------------------
 *   priorityRank ASC, exposureBand ASC, exposureCents DESC, priorityAt ASC, id ASC
 *
 * That is exactly, column for column, the index R2 hand-wrote:
 *
 *   ("orgId", "state", "priorityRank", "exposureBand", "exposureCents" DESC,
 *    "priorityAt", "id")
 *
 * with `orgId` and `state` as the equality prefix. `priorityTier` is deliberately
 * NOT in the ORDER BY: the tier ordering — including "Pipeline outranks every
 * dollar figure" — is materialised into `priorityRank` by `./priority-rank.ts`,
 * because ordering by the tier STRING would throw the index away and sort the
 * tenant's whole open set in memory on every page.
 *
 * `exposureCents DESC` puts NULLs FIRST in Postgres, which is precisely the C-1
 * trap `exposureBand` exists to disarm: `exposureBand ASC` sorts every priced
 * row ahead of every unpriced one, and the DB CHECK
 * `("exposureCents" IS NULL) = ("exposureBand" = 1)` guarantees band 0 contains
 * no NULLs at all. So an unpriced card can never masquerade as the biggest
 * number on the screen. The `DESC` in the ORDER BY matches the `DESC` in the
 * index declaration, so the scan stays ordered.
 *
 * ------------------------------------------------------------------------
 * THE ENVELOPE'S TOTALS ARE COMPUTED UNDER THE PAGE'S OWN FILTERS (C-1)
 * ------------------------------------------------------------------------
 * `totalCount`, per-basis exposure groups and `bands` all use the SAME `where`
 * as the page — minus only the keyset predicate, which is a POSITION, not a filter.
 * A header that totals the unfiltered tenant while the list shows a filtered
 * subset is a number the owner cannot reconcile with what is on screen.
 *
 * THERE IS NO GRAND EXPOSURE TOTAL. `evidence`, `invoice`, and `estimate` are
 * different claims about money; summing them produced the measured $28.4k fake
 * headline. Each subtotal below is constrained to one stored `exposureBasis`.
 *
 * ------------------------------------------------------------------------
 * asOf DISCIPLINE (the ./needs-attention/read.ts precedent, §11)
 * ------------------------------------------------------------------------
 * The first page fixes `asOf`; every later page carries it inside the signed
 * cursor and every row read — page AND aggregates — is bounded by
 * `createdAt <= asOf`. A row inserted mid-traversal therefore cannot shift the
 * pages behind the reader or move a total the reader already saw. The whole
 * envelope is read in ONE `RepeatableRead` tenant transaction, so the page and
 * its counts cannot come from two different instants either.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import type { OrgSession } from "@/lib/require-auth";
import { withOrg } from "@/lib/with-org";
import { deriveInboxAllowedActions } from "./allowed-actions";
import { inboxSourceLinksForRows } from "./source-links";
import {
  intelligenceFromProposedArgs,
  isCurrentInboxIntelligence,
} from "./intelligence-contract";
import { inboxIntelligenceDisplayCopy, pipelineAlarmLocalReason } from "./intelligence-display";
import { evaluateGmailConnectionHealth, GMAIL_CAPABILITY_STREAM, type PipelineHealthEvaluation } from "./pipeline-health-evaluations";
import {
  inboxAfterCursor,
  inboxFilterHash,
  mintInboxCursor,
  verifyInboxCursor,
  type InboxCursorFields,
} from "./cursor";
import {
  INBOX_LIST_MAX_PAGE_SIZE,
  canonicalInboxFilters,
  isExposureBasis,
  toPriorityTier,
  type CanonicalInboxFilters,
  type InboxBandSummary,
  type InboxExposureSummary,
  type InboxListEnvelope,
  type InboxListFilters,
  type InboxListItem,
} from "./list-types";

const DEFAULT_PAGE_SIZE = 25;
/** ONE ceiling, shared with `allowed-actions.ts`'s derived dry-run budget. */
const MAX_PAGE_SIZE = INBOX_LIST_MAX_PAGE_SIZE;

/**
 * `open` is THE WORK: every state that still holds its dedupe slot except
 * `Suppressed`, which is a snooze and is meant to be out of sight until it
 * expires. `activity` is what has already been decided or hidden — `Resolved`
 * (the only terminal state) plus `Suppressed`, so a snoozed card is always
 * reachable rather than gone.
 *
 * KNOWN GAP, STATED: returning an EXPIRED snooze (`suppressedUntil <= now`) to
 * the `open` view is the sweeper's job, not this read path's — the executor is
 * the only writer of `state` (§6), and an `OR` on `suppressedUntil` here would
 * cost the ordered index scan the whole surface depends on. Until that sweeper
 * ships (R8), an expired snooze is visible under `activity`, not `open`.
 */
const OPEN_STATES = ["Open", "Processing", "Escalated", "Blocked"] as const;
const ACTIVITY_STATES = ["Resolved", "Suppressed"] as const;

/** Columns the list renders. Nothing here is a money computation — exposure was
 *  priced by `./reprice.ts` and is READ, never re-derived per request. */
const LIST_SELECT = {
  id: true,
  kind: true,
  reasonCode: true,
  sourceAgent: true,
  sourceType: true,
  entityType: true,
  entityId: true,
  state: true,
  executionState: true,
  // The CAS pair the R7 action buttons pin their decision to (see
  // `InboxListItem.version` / `.sourceFingerprint`).
  version: true,
  sourceFingerprint: true,
  proposalHash: true,
  proposedActionKey: true,
  proposedArgs: true,
  proposedBy: true,
  reopenedCount: true,
  businessDueAt: true,
  slaDueAt: true,
  priorityTier: true,
  priorityRank: true,
  priorityAt: true,
  firstSeenAt: true,
  exposureCents: true,
  exposureBand: true,
  exposureBasis: true,
  exposureAt: true,
  customerId: true,
  loadId: true,
  financialsId: true,
  evidenceId: true,
  blockedReason: true,
  createdAt: true,
} as const;

type RawRow = Prisma.InboxItemGetPayload<{ select: typeof LIST_SELECT }>;
type DisplayCopy = { summary: string; whyNow: string };

/** An open Gmail alarm may outlive the status that originally fired it. Render
 * current connection facts from the same tenant snapshot as the page; leave the
 * stored alert and its CAS pair untouched for the scheduled watch to resolve. */
function currentGmailAlarmCopy(evaluation: PipelineHealthEvaluation): DisplayCopy {
  if (evaluation.verdict === "fire") {
    return gmailFailureClassCopy(evaluation.detail);
  }
  if (evaluation.verdict === "hold") {
    return {
      summary: "Gmail connection setup is in progress.",
      whyNow: "Check Emails for the current connection status; the next system check will update this alert.",
    };
  }
  return {
    summary: evaluation.detail.connected === 0
      ? "No Gmail mailbox remains connected."
      : "Gmail connection status has recovered.",
    whyNow: "The next scheduled system check will clear this alert.",
  };
}

/** The alarm is org-wide, but individual mailboxes may be private. Neither a
 * live refresh nor a historical card may disclose an address, count, or sync
 * time to a Decisions reader without the mailbox's own view permission. */
function gmailFailureClassCopy(detail: Record<string, unknown>): DisplayCopy {
  const mailboxes = Array.isArray(detail.mailboxes) ? detail.mailboxes : [];
  const statuses = new Set(mailboxes.map((mailbox) =>
    mailbox !== null && typeof mailbox === "object" && !Array.isArray(mailbox)
      ? (mailbox as Record<string, unknown>).status
      : null
  ));
  if (statuses.has("ReauthRequired")) {
    return {
      summary: "A Gmail connection needs to be reconnected.",
      whyNow: "Ask its mailbox owner to reconnect it from Emails; mail intake may be paused.",
    };
  }
  if (statuses.has("Error")) {
    return {
      summary: "A Gmail connection did not finish connecting.",
      whyNow: "Ask its mailbox owner to reconnect it from Emails.",
    };
  }
  if (statuses.has("WatchLapsed")) {
    return {
      summary: "A Gmail push watch has lapsed.",
      whyNow: "Check the Gmail watch-renewal job; mail may arrive only through catch-up until renewal succeeds.",
    };
  }
  return {
    summary: "A Gmail connection needs attention.",
    whyNow: "Ask its mailbox owner to check the current status in Emails.",
  };
}

/** A cursor this surface refuses, carrying WHY so the route can 400 honestly. */
export class InboxCursorRejectedError extends Error {
  readonly status: "tampered" | "filter-mismatch" | "malformed";

  constructor(status: "tampered" | "filter-mismatch" | "malformed") {
    super(`inbox read: cursor rejected (${status})`);
    this.name = "InboxCursorRejectedError";
    this.status = status;
  }
}

export interface ListInboxItemsInput {
  orgId: string;
  filters?: InboxListFilters;
  limit?: number;
  cursor?: string | null;
  /** The caller's frozen instant — the FIRST page's `asOf`. */
  now: Date;
  /**
   * WHO is looking. Used ONLY to derive `allowedActions` — the live membership
   * row is re-read from this id, so the role that decides which buttons are
   * drawn is the database's, never the session's claim (C-2).
   *
   * Optional so a non-interactive caller (a crossfoot, a report) can list
   * without paying for the dry-runs; those rows come back with an EMPTY
   * `allowedActions`, which is the truthful answer for "nobody is looking".
   */
  actorUserId?: string | null;
  /** Full resolved actor for per-mailbox Gmail view authorization. A caller
   * without one receives no provider-email links (fail closed). */
  actor?: OrgSession | null;
}

function whereForFilters(orgId: string, filters: CanonicalInboxFilters, asOf: Date) {
  const states = filters.view === "activity" ? ACTIVITY_STATES : OPEN_STATES;
  const q = filters.q;
  return {
    orgId,
    state: { in: [...states] },
    ...(filters.kind !== null ? { kind: filters.kind } : {}),
    ...(filters.sourceAgent !== null ? { sourceAgent: filters.sourceAgent } : {}),
    // Free text over the three columns that identify a card without a title:
    // WHY it exists (reasonCode), WHAT it is (kind) and WHICH row it is about
    // (entityId). Deliberately NOT a join — a search that widens into other
    // tables changes which rows the totals must cover, and the totals are the
    // thing this envelope promises to keep honest.
    ...(q !== null
      ? {
          OR: [
            { reasonCode: { contains: q, mode: "insensitive" as const } },
            { kind: { contains: q, mode: "insensitive" as const } },
            { entityId: { contains: q, mode: "insensitive" as const } },
          ],
        }
      : {}),
    // §11 asOf: later pages only see rows that already existed at the instant
    // the first page fixed.
    createdAt: { lte: asOf },
  };
}

function toListItem(
  row: RawRow,
  allowedActions: readonly string[],
  sourceLinks: InboxListItem["sourceLinks"],
  liveGmailCopy: DisplayCopy | null
): InboxListItem {
  const gmailCopy = row.kind === "pipeline_alarm" && row.entityId === GMAIL_CAPABILITY_STREAM
    ? liveGmailCopy ?? gmailFailureClassCopy(
        row.proposedArgs !== null && typeof row.proposedArgs === "object" && !Array.isArray(row.proposedArgs)
          ? row.proposedArgs as Record<string, unknown>
          : {}
      )
    : null;
  const parsedIntelligence = intelligenceFromProposedArgs(row.proposedArgs);
  const currentIntelligence = isCurrentInboxIntelligence(parsedIntelligence, row)
    ? parsedIntelligence
    : null;
  const intelligence =
    currentIntelligence === null
      ? null
      : (() => {
          const display = gmailCopy ?? inboxIntelligenceDisplayCopy({
            kind: row.kind,
            proposedArgs: row.proposedArgs,
            exposureCents: row.exposureCents,
            fallbackSummary: currentIntelligence.summary,
            fallbackWhyNow: currentIntelligence.whyNow,
          });
          return {
            ...currentIntelligence,
            ...display,
            recommendedActionId:
              currentIntelligence.recommendedActionId !== null &&
              allowedActions.includes(currentIntelligence.recommendedActionId)
                ? currentIntelligence.recommendedActionId
                : null,
          };
        })();
  return {
    id: row.id,
    kind: row.kind,
    version: row.version,
    sourceFingerprint: row.sourceFingerprint,
    proposedActionKey: row.proposedActionKey,
    proposedBy: row.proposedBy,
    reopenedCount: row.reopenedCount,
    businessDueAt: row.businessDueAt?.toISOString() ?? null,
    slaDueAt: row.slaDueAt?.toISOString() ?? null,
    intelligence,
    // Server-computed; the client renders exactly this (see `allowed-actions.ts`).
    allowedActions: [...allowedActions],
    // A pipeline alarm with no AI judgment yet would print its raw alarm type ("unconfigured");
    // show the locally-derived sentence instead (a dead Gmail mailbox names itself).
    reasonCode:
      row.kind === "pipeline_alarm" && intelligence === null
        ? (gmailCopy
            ? `${gmailCopy.summary} ${gmailCopy.whyNow}`
            : pipelineAlarmLocalReason(row.proposedArgs) ?? row.reasonCode)
        : row.reasonCode,
    sourceAgent: row.sourceAgent,
    sourceType: row.sourceType,
    entityType: row.entityType,
    entityId: row.entityId,
    state: row.state,
    executionState: row.executionState,
    priorityTier: toPriorityTier(row.priorityTier),
    priorityRank: row.priorityRank,
    priorityAt: row.priorityAt.toISOString(),
    firstSeenAt: row.firstSeenAt.toISOString(),
    exposureCents: row.exposureCents,
    exposureBand: row.exposureBand,
    // A stored basis outside the closed vocabulary reads as "none" — the honest
    // answer for "the row claims a basis nothing recognises". It never changes
    // the MONEY, only the sentence shown beside it.
    exposureBasis: isExposureBasis(row.exposureBasis) ? row.exposureBasis : "none",
    exposureAt: row.exposureAt === null ? null : row.exposureAt.toISOString(),
    customerId: row.customerId,
    loadId: row.loadId,
    financialsId: row.financialsId,
    evidenceId: row.evidenceId,
    blockedReason: row.blockedReason,
    sourceLinks,
  };
}

export async function listInboxItems(input: ListInboxItemsInput): Promise<InboxListEnvelope> {
  const filters = canonicalInboxFilters(input.filters);
  const filterHash = inboxFilterHash(filters);
  const limit = Math.min(Math.max(input.limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);

  let cursor: InboxCursorFields | null = null;
  if (input.cursor != null && input.cursor.length > 0) {
    const verified = verifyInboxCursor(input.cursor, { orgId: input.orgId, filterHash });
    if (verified.status !== "valid") throw new InboxCursorRejectedError(verified.status);
    cursor = verified.cursor;
  }
  const asOf = cursor !== null ? new Date(cursor.asOf) : input.now;

  const { rows, bandGroups, sourceLinksByItem, liveGmailCopy } = await withOrg(
    input.orgId,
    async (tx) => {
      const base = whereForFilters(input.orgId, filters, asOf);
      const page = (await tx.inboxItem.findMany({
        // COMPOSED WITH `AND`, NEVER SPREAD — a MEASURED, shipped bug
        // (2026-08-18). `base` carries an `OR` when a free-text `q` is engaged,
        // and `afterCursor` carries an `OR` always. Object spread does not merge
        // same-named keys, it REPLACES them: `{ ...base, ...afterCursor(c) }`
        // silently dropped the search from every page after the first, while
        // `totalCount` and the band sums — which use `base` alone — kept
        // describing the correctly filtered set. A search that works on page 1
        // and quietly returns everything afterwards, under a header insisting it
        // did not. `AND` composes the two predicates instead of letting one
        // erase the other, and it stays correct no matter which future filter
        // also needs an `OR`.
        where: cursor === null ? base : { AND: [base, inboxAfterCursor(cursor)] },
        select: LIST_SELECT,
        orderBy: [
          { priorityRank: "asc" },
          { exposureBand: "asc" },
          { exposureCents: "desc" },
          { priorityAt: "asc" },
          { id: "asc" },
        ],
        take: limit + 1,
      })) as RawRow[];

      // ONE aggregate serves both the band breakdown and both totals, under the
      // SAME `where` as the page (minus the keyset position) and inside the same
      // snapshot. Counting twice with two predicates is how a header and a list
      // start disagreeing.
      const groups = await tx.inboxItem.groupBy({
        by: ["exposureBand", "exposureBasis"],
        where: base,
        _count: { _all: true },
        _sum: { exposureCents: true },
      });
      const sourceLinksByItem = await inboxSourceLinksForRows(
        tx,
        input.orgId,
        page,
        input.actor ?? null
      );
      const hasOpenGmailAlarm = page.some((row) =>
        row.kind === "pipeline_alarm" &&
        row.entityId === GMAIL_CAPABILITY_STREAM &&
        row.state !== "Resolved"
      );
      const gmailEvaluation = hasOpenGmailAlarm
        ? (await evaluateGmailConnectionHealth(tx, input.orgId, input.now))[0]
        : null;
      return {
        rows: page,
        bandGroups: groups,
        sourceLinksByItem,
        liveGmailCopy: gmailEvaluation ? currentGmailAlarmCopy(gmailEvaluation) : null,
      };
    },
    { isolationLevel: "RepeatableRead" }
  );

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;

  const countsByBand = new Map<number, number>();
  for (const group of bandGroups) {
    countsByBand.set(
      group.exposureBand,
      (countsByBand.get(group.exposureBand) ?? 0) + group._count._all
    );
  }
  const bands: InboxBandSummary[] = [...countsByBand.entries()]
    .map(([band, count]) => ({ band, count }))
    .sort((a, b) => a.band - b.band);

  const exposureGroups: InboxExposureSummary[] = bandGroups
    .filter((group) => group.exposureBand === 0)
    .map((group) => {
      if (!isExposureBasis(group.exposureBasis)) {
        throw new Error(
          `inbox read: priced rows carry unknown exposure basis ${JSON.stringify(group.exposureBasis)}`
        );
      }
      if (group._sum.exposureCents === null) {
        // The database CHECK says band 0 is priced. A NULL sum here is corrupted
        // money state, never a zero and never something the header should hide.
        throw new Error(
          `inbox read: priced ${group.exposureBasis} group has no exposure cents`
        );
      }
      return {
        basis: group.exposureBasis,
        count: group._count._all,
        exposureCents: group._sum.exposureCents,
      };
    })
    .sort((a, b) => (a.basis < b.basis ? -1 : a.basis > b.basis ? 1 : 0));

  // AFTER the envelope transaction, in its own — see `deriveInboxAllowedActions`
  // for why N live re-derives may not ride inside the page's RepeatableRead read.
  const actionActorUserId = input.actor?.userId ?? input.actorUserId ?? null;
  const allowed =
    actionActorUserId !== null && actionActorUserId.length > 0 && pageRows.length > 0
      ? await deriveInboxAllowedActions(
          input.orgId,
          actionActorUserId,
          pageRows.map((row) => ({ id: row.id, kind: row.kind, state: row.state }))
        )
      : new Map<string, string[]>();

  return {
    asOf: asOf.toISOString(),
    items: pageRows.map((row) =>
      toListItem(
        row,
        allowed.get(row.id) ?? [],
        sourceLinksByItem.get(row.id) ?? [],
        row.kind === "pipeline_alarm" && row.entityId === GMAIL_CAPABILITY_STREAM && row.state !== "Resolved"
          ? liveGmailCopy
          : null
      )
    ),
    nextCursor:
      hasMore && last !== null
        ? mintInboxCursor({
            orgId: input.orgId,
            priorityRank: last.priorityRank,
            exposureBand: last.exposureBand,
            exposureCents: last.exposureCents,
            priorityAt: last.priorityAt.toISOString(),
            id: last.id,
            asOf: asOf.toISOString(),
            filterHash,
          })
        : null,
    totalCount: bands.reduce((sum, band) => sum + band.count, 0),
    exposureGroups,
    bands,
  };
}
