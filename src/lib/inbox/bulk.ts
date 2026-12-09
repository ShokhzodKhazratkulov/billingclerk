/**
 * BULK APPROVE — owner ruling D5, and the most dangerous button in the product.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY IT IS N INDEPENDENT TRANSACTIONS AND NOT ONE
 * ────────────────────────────────────────────────────────────────────────────
 * `withOrg`'s transaction ceiling is 15s / 5s maxWait, MEASURED at
 * `src/lib/with-org.ts:73-75`. A 47-row bulk approve in one transaction blows
 * it — and a blown transaction after thirty bookings have committed is the worst
 * possible shape, because the rollback is silent and the operator saw a spinner.
 *
 * So contract §5.3 is implemented literally: **N independent single-item local
 * transactions under one batch receipt.** Each member is a full
 * `executeInboxAction` call — its own `requestId`, its own advisory lock, its
 * own live membership re-read, its own CAS, its own `preconditions()` re-derive,
 * its own money write, its own receipt, its own `observe()`. There is no bulk
 * fast path, and there is deliberately no code here that could become one.
 *
 * THE CONSEQUENCE THAT MATTERS: **a drifted member SKIPS, it never books.** The
 * batch's pre-flight sum is a UI courtesy; the per-member `preconditions()` is
 * the truth, and a card whose invoice was paid in another tab comes back
 * `stale_content` while its forty-six siblings commit. Partial success is a
 * first-class outcome, reported per item.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * THE THREE SERVER-SIDE GATES (all C-2 — the client's numbers gate nothing)
 * ────────────────────────────────────────────────────────────────────────────
 *  1. **THE TYPED TOTAL MUST EQUAL THE SERVER'S OWN SUM, EXACTLY.** The request
 *     carries `typedConfirmationCents`; the server re-reads every member's
 *     `exposureCents` and sums it in integer cents. A mismatch of one penny
 *     refuses the whole batch. The operator typed a number because they read a
 *     number — if the two disagree, the screen they read is stale and the batch
 *     they think they are approving is not the batch that would run.
 *  2. **A PER-BATCH DOLLAR CAP, configured in `AppConfig` and DEFAULTING LOW.**
 *     `INBOX_BULK_DEFAULT_CAP_CENTS` is $5,000. §5.3: "capped, defaulting low".
 *  3. **A HARD MEMBER-COUNT CEILING.** The dollar cap alone does not bound the
 *     work: fifty unpriced cards sum to nothing at all. They cannot be in a
 *     batch anyway (see below), but the ceiling exists so the bound on RUNTIME
 *     is a constant rather than a consequence of the money.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * AN UNPRICED CARD MAY NOT BE IN A BATCH (C-5)
 * ────────────────────────────────────────────────────────────────────────────
 * `exposureCents IS NULL` means "no exposure is derivable" — a finding, never 0.
 * Including such a card would either (a) contribute 0 to the typed total, so the
 * operator confirms a dollar figure that does not describe what they are
 * approving, or (b) force the server to coerce the NULL, which is the exact
 * money-boundary violation this repository logs as its most expensive class. The
 * card is refused from the batch, by name, and can still be decided one by one.
 *
 * SERVER-ONLY.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import { withOrg } from "@/lib/with-org";
import { logActionCritical } from "@/lib/audit-critical";
import { captureError } from "@/lib/observe";
import { MoneyError } from "@/lib/money";
import {
  isPaymentCutoverDriftError,
  isPaymentCutoverPendingError,
} from "@/lib/payments/payment-errors";
import type { OrgSession } from "@/lib/require-auth";
import { findInboxAction } from "./actions/catalog";
import type { InboxActor } from "./actions/handler-contract";
import type { InboxActionResult } from "./action-result";
import { executeInboxAction, type InboxExecutorOptions } from "./executor";

/**
 * The `AppConfig` key holding the per-batch ceiling, in integer cents.
 *
 * `AppConfig` is a GLOBAL key/value store (no `orgId` column — verified against
 * the schema), so this ceiling is deployment-wide rather than per-tenant. Stated
 * rather than implied: a future per-tenant cap needs a tenant-scoped table, and
 * silently reading a global value as if it were per-tenant would be a tenancy
 * claim nothing enforces.
 */
export const INBOX_BULK_CAP_KEY = "inbox.bulk.max_total_cents";

/** $5,000. LOW on purpose (§5.3) — a ceiling that never bites is not a ceiling. */
export const INBOX_BULK_DEFAULT_CAP_CENTS = 500_000;

/** The runtime bound. See gate 3 in this module's header. */
export const INBOX_BULK_MAX_ITEMS = 50;

export type InboxBulkRefusalCode =
  | "action_unknown"
  | "action_not_bulk_eligible"
  | "too_many_items"
  | "duplicate_items"
  | "item_not_found"
  | "item_unpriced"
  | "mixed_exposure_basis"
  | "confirmation_mismatch"
  | "cap_exceeded";

export interface InboxBulkMember {
  readonly itemId: string;
  readonly outcome: InboxActionResult["outcome"];
  readonly resultCode: string;
  readonly commandId: string | null;
  /** The exposure this member contributed to the confirmed total. */
  readonly exposureCents: number;
}

export type InboxBulkResult =
  | {
      readonly ok: false;
      readonly code: InboxBulkRefusalCode;
      readonly reason: string;
      /** The server's OWN sum, so a mismatching client can show the truth. */
      readonly serverTotalCents: number | null;
    }
  | {
      readonly ok: true;
      readonly batchId: string;
      readonly actionId: string;
      readonly requested: number;
      readonly succeeded: number;
      readonly skipped: number;
      readonly failed: number;
      readonly confirmedTotalCents: number;
      readonly exposureBasis: string;
      readonly capCents: number;
      readonly members: readonly InboxBulkMember[];
    };

export interface InboxBulkInput {
  readonly orgId: string;
  readonly session: OrgSession;
  readonly actor: InboxActor;
  readonly actionId: string;
  readonly itemIds: readonly string[];
  /** The number the operator TYPED, in integer cents. Must equal the server's
   *  own sum exactly. */
  readonly typedConfirmationCents: number;
  /** Per-member idempotency: `${batchId}:${itemId}` is each member's own
   *  `requestId`, so a retried BATCH replays each member's receipt rather than
   *  re-booking it, and two different batches over the same card are two
   *  different decisions. */
  readonly batchId: string;
  readonly args?: unknown;
  readonly now: Date;
  /**
   * THE SAME SEAM `executor.ts` already carries, forwarded per member.
   *
   * `undefined` on every production path — nothing sets it and the bulk route
   * does not accept it. It exists so the "one member throws" branch below can be
   * entered DETERMINISTICALLY on a real database, which is the only way to prove
   * that a member exploding does not abort the batch or roll back the members
   * that already committed. A mock-shaped test of that branch would prove the
   * mock works; this repository has been bitten by exactly that before
   * (`ar-agent/fake-tx.fixture.ts`'s own header).
   */
  readonly executorOptions?: InboxExecutorOptions;
}

/** Read the cap. A malformed stored value falls back to the LOW default and is
 *  reported — never parsed permissively into a bigger number than intended. */
export async function readInboxBulkCapCents(tx: Prisma.TransactionClient): Promise<number> {
  const row = await tx.appConfig.findUnique({
    where: { key: INBOX_BULK_CAP_KEY },
    select: { value: true },
  });
  if (row === null) return INBOX_BULK_DEFAULT_CAP_CENTS;
  const parsed = Number.parseInt(row.value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    captureError(new MoneyError(`${INBOX_BULK_CAP_KEY} is not positive integer cents`), {
      scope: "inbox.bulk.cap_malformed",
      extra: { value: row.value },
    });
    return INBOX_BULK_DEFAULT_CAP_CENTS;
  }
  return parsed;
}

interface PreflightOk {
  readonly ok: true;
  readonly totalCents: number;
  readonly exposureBasis: string;
  readonly capCents: number;
  readonly exposureByItem: ReadonlyMap<string, number>;
}
type Preflight = PreflightOk | Extract<InboxBulkResult, { ok: false }>;

/**
 * THE SERVER'S OWN RECOMPUTE, in one transaction, before any effect.
 *
 * It reads the rows itself. Nothing from the request is used as a fact except
 * the list of ids and the typed number it is checking.
 */
async function preflight(input: InboxBulkInput): Promise<Preflight> {
  return withOrg(input.orgId, async (tx) => {
    const rows = await tx.inboxItem.findMany({
      where: { orgId: input.orgId, id: { in: [...input.itemIds] } },
      select: { id: true, exposureCents: true, exposureBasis: true, kind: true },
    });
    if (rows.length !== input.itemIds.length) {
      const found = new Set(rows.map((r) => r.id));
      const missing = input.itemIds.filter((id) => !found.has(id));
      return {
        ok: false as const,
        code: "item_not_found" as const,
        reason: `${missing.length} of the selected cards are not in this organization`,
        serverTotalCents: null,
      };
    }

    // NULL money is the first and most specific refusal. An unpriced row also
    // carries basis="none", so checking basis uniformity first launders the
    // actual C-5 failure into a generic mixed-basis message.
    const unpriced = rows.find((row) => row.exposureCents === null);
    if (unpriced) {
      return {
        ok: false as const,
        code: "item_unpriced" as const,
        reason:
          `card ${unpriced.id} has no derivable exposure, so it cannot be part of a total anyone ` +
          `can confirm — decide it on its own`,
        serverTotalCents: null,
      };
    }

    const bases = new Set(rows.map((row) => row.exposureBasis));
    if (bases.size !== 1) {
      return {
        ok: false as const,
        code: "mixed_exposure_basis" as const,
        reason:
          "the selected cards use different exposure bases; review payment evidence, invoice balance, " +
          "and estimates as separate batches",
        serverTotalCents: null,
      };
    }
    const exposureBasis = rows[0].exposureBasis;
    const exposureByItem = new Map<string, number>();
    let totalCents = 0;
    for (const row of rows) {
      // Narrowed by the explicit NULL pass above. Keep the branch at the sum
      // too so a future row-shape change cannot make NULL reach arithmetic.
      if (row.exposureCents === null) {
        throw new MoneyError(`inbox bulk: card ${row.id} became unpriced`);
      }
      if (!Number.isInteger(row.exposureCents)) {
        // C-5: throw on garbage rather than summing it.
        throw new MoneyError(
          `inbox bulk: card ${row.id} carries non-integer exposure ${JSON.stringify(row.exposureCents)}`
        );
      }
      exposureByItem.set(row.id, row.exposureCents);
      totalCents += row.exposureCents;
    }
    if (!Number.isSafeInteger(totalCents)) {
      throw new MoneyError(`inbox bulk: the batch total exceeds safe integer cents (${totalCents})`);
    }

    if (totalCents !== input.typedConfirmationCents) {
      return {
        ok: false as const,
        code: "confirmation_mismatch" as const,
        reason:
          `the confirmed total (${input.typedConfirmationCents} cents) does not equal the selection's ` +
          `actual exposure (${totalCents} cents) — the screen you typed from is out of date`,
        serverTotalCents: totalCents,
      };
    }

    const capCents = await readInboxBulkCapCents(tx);
    if (totalCents > capCents) {
      return {
        ok: false as const,
        code: "cap_exceeded" as const,
        reason: `this batch totals ${totalCents} cents, above the ${capCents}-cent per-batch ceiling`,
        serverTotalCents: totalCents,
      };
    }

    return { ok: true as const, totalCents, exposureBasis, capCents, exposureByItem };
  });
}

/**
 * Run a bulk approve.
 *
 * The members run SEQUENTIALLY. Concurrency would multiply the peak database
 * load by the batch size at exactly the moment the most expensive re-derive in
 * the system is running N times, and the whole point of the batch is that its
 * members are independent — nothing about the outcome depends on their order.
 */
export async function executeInboxBulk(input: InboxBulkInput): Promise<InboxBulkResult> {
  const definition = findInboxAction(input.actionId);
  if (definition === null) {
    return {
      ok: false,
      code: "action_unknown",
      reason: `no such inbox action ${JSON.stringify(input.actionId)}`,
      serverTotalCents: null,
    };
  }
  if (!definition.bulkEligible) {
    // DECLARED, not inferred. An action that needs per-card judgement (a
    // write-off reason, a payer choice) cannot have that supplied once for fifty
    // cards, and an irreversible remote send must never be a batch.
    return {
      ok: false,
      code: "action_not_bulk_eligible",
      reason: `"${definition.id}" may not be run in bulk`,
      serverTotalCents: null,
    };
  }
  const unique = new Set(input.itemIds);
  if (unique.size !== input.itemIds.length) {
    // Two copies of one id would derive ONE requestId, so the second would
    // replay the first's receipt and the batch would report a decision it never
    // made. Refuse rather than silently de-duplicate.
    return {
      ok: false,
      code: "duplicate_items",
      reason: "the selection contains the same card more than once",
      serverTotalCents: null,
    };
  }
  if (input.itemIds.length === 0 || input.itemIds.length > INBOX_BULK_MAX_ITEMS) {
    return {
      ok: false,
      code: "too_many_items",
      reason: `a batch must hold between 1 and ${INBOX_BULK_MAX_ITEMS} cards`,
      serverTotalCents: null,
    };
  }

  const checked = await preflight(input);
  if (!checked.ok) return checked;

  const members: InboxBulkMember[] = [];
  for (const itemId of input.itemIds) {
    // Each member re-reads its OWN CAS pair. The batch request carries none:
    // asking the client for fifty (version, fingerprint) pairs would make a
    // stale page fail the whole batch, and accepting them without re-reading
    // would let a client pin a decision to a world it invented.
    const pins = await withOrg(input.orgId, (tx) =>
      tx.inboxItem.findFirst({
        where: { orgId: input.orgId, id: itemId },
        select: { version: true, sourceFingerprint: true },
      })
    );
    if (pins === null) {
      members.push({
        itemId,
        outcome: "rejected",
        resultCode: "item_not_found",
        commandId: null,
        exposureCents: checked.exposureByItem.get(itemId) ?? 0,
      });
      continue;
    }

    let result: InboxActionResult;
    try {
      result = await executeInboxAction(
        {
          orgId: input.orgId,
          actor: input.actor,
          itemId,
          actionId: definition.id,
          // ONE key per (batch, item): a retried batch replays, a new batch is a
          // new decision.
          requestId: `${input.batchId}:${itemId}`.slice(0, 200),
          args: input.args ?? {},
          expectedVersion: pins.version,
          expectedFingerprint: pins.sourceFingerprint,
          now: input.now,
        },
        input.executorOptions ?? {}
      );
    } catch (e) {
      // Only the disabled deployment-wide gate aborts the loop. Invoice-local
      // drift is one member's fail-closed outcome: earlier members may already
      // have committed, so it must remain visible in the partial batch receipt.
      if (isPaymentCutoverPendingError(e)) throw e;
      const resultCode = isPaymentCutoverDriftError(e)
        ? "cutover_drift"
        : "effect_failed";
      // ONE MEMBER'S THROW MUST NOT ABORT THE BATCH. The forty-nine cards behind
      // it are independent decisions, and a thrown member has (on the local
      // lane) committed nothing at all.
      captureError(e, {
        scope: "inbox.bulk.member",
        extra: { orgId: input.orgId, batchId: input.batchId, itemId, actionId: definition.id },
      });
      members.push({
        itemId,
        outcome: "failed",
        resultCode,
        commandId: null,
        exposureCents: checked.exposureByItem.get(itemId) ?? 0,
      });
      continue;
    }

    members.push({
      itemId,
      outcome: result.outcome,
      resultCode: result.resultCode,
      commandId: result.commandId,
      exposureCents: checked.exposureByItem.get(itemId) ?? 0,
    });
  }

  const succeeded = members.filter((m) => m.outcome === "succeeded").length;
  const failed = members.filter((m) => m.outcome === "failed" || m.outcome === "unknown").length;
  const skipped = members.length - succeeded - failed;

  // THE BATCH RECEIPT. One CRITICAL audit row naming every member and what
  // happened to it — the thing that makes "which of the forty-seven actually
  // booked?" a query rather than an investigation. Written after the members, in
  // its own transaction, because a failure to write it must not roll back money
  // that has already committed under its own receipts (each member has one).
  const outcomesByItem = members.map((m) => `${m.itemId}=${m.resultCode}`).join(",");
  try {
    await withOrg(input.orgId, (tx) =>
      logActionCritical(
        input.session,
        {
          action: "inbox.bulk_approved",
          entityType: "InboxBatch",
          entityId: input.batchId,
          changes: {
            after: {
              actionId: definition.id,
              requested: members.length,
              succeeded,
              skipped,
              failed,
              confirmedTotalCents: checked.totalCents,
              exposureBasis: checked.exposureBasis,
              capCents: checked.capCents,
              actorChannel: input.actor.channel,
              // Bounded: the audit column is not a log sink. Fifty
              // `id=resultCode` pairs fit comfortably; the per-member receipts
              // are the authoritative record either way.
              outcomes: outcomesByItem.slice(0, 4000),
            },
          },
        },
        tx
      )
    );
  } catch (e) {
    captureError(e, {
      scope: "inbox.bulk.receipt",
      extra: { orgId: input.orgId, batchId: input.batchId, members: members.length },
    });
  }

  return {
    ok: true,
    batchId: input.batchId,
    actionId: definition.id,
    requested: members.length,
    succeeded,
    skipped,
    failed,
    confirmedTotalCents: checked.totalCents,
    exposureBasis: checked.exposureBasis,
    capCents: checked.capCents,
    members,
  };
}
