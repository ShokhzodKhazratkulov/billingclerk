import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  INBOX_BULK_CAP_KEY,
  INBOX_BULK_DEFAULT_CAP_CENTS,
  INBOX_BULK_MAX_ITEMS,
  executeInboxBulk,
} from "./bulk";
import type { InboxExecutorOptions } from "./executor";
import { findInboxAction } from "./actions/catalog";
import { findInboxHandler, type RegisteredInboxHandler } from "./actions/handlers";
import { PostPaymentError } from "@/lib/payments/payment-errors";
import {
  HAS_DB,
  NOW,
  ORG_ID,
  USER_EMAIL,
  USER_ID,
  auditActions,
  clearAppConfig,
  closeFixture,
  commandsForItem,
  financialsRow,
  itemRow,
  openFixture,
  payInvoiceBehindTheCard,
  seedReconWorld,
  setAppConfig,
} from "./actions/handlers/recon-money.db.fixture";

/**
 * BULK APPROVE against REAL Postgres, through the REAL executor and the REAL
 * matcher.
 *
 * THE HEADLINE ASSERTION is the drifted-member skip: a batch of three cards in
 * which ONE invoice is paid behind the operator's back must book the other two
 * and SKIP that one — not book it, not abort the batch, and not report success
 * for it. Everything else in this file is the perimeter around that claim.
 *
 * ⚠️ No producer writes `InboxItem` yet (R11); every card here is a fixture row.
 */

const session = { orgId: ORG_ID, userId: USER_ID, email: USER_EMAIL, role: "owner" };
const actor = { ...session, channel: "web" as const, clientId: null, grantId: null };

let batchSeq = 0;
function bulk(over: {
  itemIds: string[];
  typedConfirmationCents: number;
  actionId?: string;
  batchId?: string;
  executorOptions?: InboxExecutorOptions;
}) {
  return executeInboxBulk({
    orgId: ORG_ID,
    session,
    actor,
    actionId: over.actionId ?? "recon.book_payment",
    itemIds: over.itemIds,
    typedConfirmationCents: over.typedConfirmationCents,
    batchId: over.batchId ?? `batch-${++batchSeq}-${Date.now()}`,
    now: NOW,
    ...(over.executorOptions ? { executorOptions: over.executorOptions } : {}),
  });
}

/**
 * A resolve seam that hands back the REAL `recon.book_payment` definition (so
 * the catalog's own bulk-eligibility gate and arg schema are unchanged) wrapped
 * around a handler whose `execute` THROWS for one target item and delegates to
 * the real handler for every other.
 */
function makeThrowingHandler(
  targetItemId: string,
  error: Error = new Error("injected fault: the process died inside the effect"),
) {
  const definition = findInboxAction("recon.book_payment");
  if (definition === null) throw new Error("recon.book_payment is not registered");
  const real = findInboxHandler("recon.book_payment");
  if (real === null) throw new Error("recon.book_payment has no handler");
  if (real.effectClass !== "local") throw new Error("expected a local handler");

  const state = { calls: 0 };
  const realExecute = real.execute.bind(real);
  const wrapped: RegisteredInboxHandler = {
    ...real,
    effectClass: "local",
    async execute(ctx: Parameters<typeof realExecute>[0]) {
      if (ctx.item.id === targetItemId) {
        state.calls += 1;
        throw error;
      }
      return realExecute(ctx);
    },
  };
  return {
    get calls() {
      return state.calls;
    },
    resolve: (actionId: string) =>
      actionId === definition.id
        ? ({ ok: true, definition, handler: wrapped } as const)
        : ({ ok: false, code: "action_unknown" } as const),
  };
}

beforeAll(async () => {
  if (!HAS_DB) return;
  await openFixture();
});
afterAll(async () => {
  if (!HAS_DB) return;
  await clearAppConfig(INBOX_BULK_CAP_KEY);
  await closeFixture();
});

describe.skipIf(!HAS_DB)("inbox bulk approve", () => {
  it("SKIPS a drifted member and books its siblings — never books it, never aborts the batch", async () => {
    const a = await seedReconWorld({ grossCents: 100_000, receivedCents: 100_000 });
    const drifted = await seedReconWorld({ grossCents: 40_000, receivedCents: 40_000 });
    const c = await seedReconWorld({ grossCents: 60_000, receivedCents: 60_000 });

    // The drift: somebody marks ONE invoice Paid in another tab, at a DIFFERENT
    // amount. No card moves, no version bumps — only the world changes, which is
    // exactly why the per-member `preconditions()` re-derive is the thing that
    // has to catch it.
    await payInvoiceBehindTheCard(drifted.financialsId, 39_000);

    const result = await bulk({
      itemIds: [a.itemId, drifted.itemId, c.itemId],
      typedConfirmationCents: 100_000 + 40_000 + 60_000,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.requested).toBe(3);
    expect(result.succeeded).toBe(2);
    expect(result.skipped).toBe(1);
    expect(result.failed).toBe(0);

    const byItem = new Map(result.members.map((m) => [m.itemId, m]));
    expect(byItem.get(a.itemId)?.resultCode).toBe("ok");
    expect(byItem.get(c.itemId)?.resultCode).toBe("ok");
    // THE SKIP, named: the live re-derive refused it.
    expect(byItem.get(drifted.itemId)?.outcome).toBe("rejected");
    expect(byItem.get(drifted.itemId)?.resultCode).toBe("stale_content");

    // THE MONEY. Two invoices booked; the drifted one still carries the OTHER
    // writer's amount, untouched — the batch did not overwrite a payment it did
    // not measure.
    expect((await financialsRow(a.financialsId)).paidAmountCents).toBe(100_000);
    expect((await financialsRow(c.financialsId)).paidAmountCents).toBe(60_000);
    expect((await financialsRow(drifted.financialsId)).paidAmountCents).toBe(39_000);

    // And the drifted CARD is visible with a reason, not silently gone.
    const stale = await itemRow(drifted.itemId);
    expect(stale.state).toBe("Blocked");
    expect(stale.blockedReason).toMatch(/re-derived/);
    expect((await itemRow(a.itemId)).state).toBe("Resolved");
  });

  it("REFUSES the whole batch when the typed total is one penny off (C-2: the server sums)", async () => {
    const a = await seedReconWorld({ grossCents: 30_000, receivedCents: 30_000 });
    const b = await seedReconWorld({ grossCents: 20_000, receivedCents: 20_000 });

    const result = await bulk({
      itemIds: [a.itemId, b.itemId],
      typedConfirmationCents: 50_001,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("confirmation_mismatch");
    // The server tells the client its OWN number, so a stale screen can be
    // corrected rather than argued with.
    expect(result.serverTotalCents).toBe(50_000);
    // NOTHING ran.
    expect((await financialsRow(a.financialsId)).paidAmountCents).toBeNull();
    expect((await financialsRow(b.financialsId)).paidAmountCents).toBeNull();
    expect((await itemRow(a.itemId)).state).toBe("Open");
  });

  it("REFUSES a batch over the AppConfig cap, and the cap defaults LOW", async () => {
    expect(INBOX_BULK_DEFAULT_CAP_CENTS).toBe(500_000);
    await setAppConfig(INBOX_BULK_CAP_KEY, "150000");
    const a = await seedReconWorld({ grossCents: 100_000, receivedCents: 100_000 });
    const b = await seedReconWorld({ grossCents: 90_000, receivedCents: 90_000 });

    const result = await bulk({ itemIds: [a.itemId, b.itemId], typedConfirmationCents: 190_000 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("cap_exceeded");
    expect((await financialsRow(a.financialsId)).paidAmountCents).toBeNull();

    // Raise the ceiling and the SAME batch runs — proving the refusal came from
    // the stored config and not from something incidental.
    await setAppConfig(INBOX_BULK_CAP_KEY, "500000");
    const second = await bulk({ itemIds: [a.itemId, b.itemId], typedConfirmationCents: 190_000 });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.succeeded).toBe(2);
    expect(second.capCents).toBe(500_000);
    await clearAppConfig(INBOX_BULK_CAP_KEY);
  });

  it("REFUSES an UNPRICED card rather than summing its NULL as zero (C-5)", async () => {
    const priced = await seedReconWorld({ grossCents: 25_000, receivedCents: 25_000 });
    const unpriced = await seedReconWorld({
      grossCents: 25_000,
      receivedCents: 25_000,
      exposureCents: null,
    });

    const result = await bulk({
      itemIds: [priced.itemId, unpriced.itemId],
      typedConfirmationCents: 25_000,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("item_unpriced");
    expect(result.reason).toContain(unpriced.itemId);
    expect((await financialsRow(priced.financialsId)).paidAmountCents).toBeNull();
  });

  it("REFUSES to add different exposure bases into one typed dollar total", async () => {
    const evidence = await seedReconWorld({
      grossCents: 25_000,
      receivedCents: 25_000,
      exposureBasis: "evidence",
    });
    const invoice = await seedReconWorld({
      grossCents: 30_000,
      receivedCents: 30_000,
      exposureBasis: "invoice",
    });

    const result = await bulk({
      itemIds: [evidence.itemId, invoice.itemId],
      typedConfirmationCents: 55_000,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("mixed_exposure_basis");
    expect(result.serverTotalCents).toBeNull();
    expect((await financialsRow(evidence.financialsId)).paidAmountCents).toBeNull();
    expect((await financialsRow(invoice.financialsId)).paidAmountCents).toBeNull();
  });

  it("REFUSES an action the catalog does not mark bulk-eligible", async () => {
    const world = await seedReconWorld({
      kind: "recon_short_pay",
      grossCents: 100_000,
      receivedCents: 90_000,
    });
    const result = await bulk({
      itemIds: [world.itemId],
      typedConfirmationCents: 90_000,
      actionId: "recon.book_short_pay",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("action_not_bulk_eligible");
    expect((await financialsRow(world.financialsId)).paidAmountCents).toBeNull();
  });

  it("REFUSES a duplicated card rather than reporting one decision twice", async () => {
    const world = await seedReconWorld({ grossCents: 10_000, receivedCents: 10_000 });
    const result = await bulk({
      itemIds: [world.itemId, world.itemId],
      typedConfirmationCents: 10_000,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("duplicate_items");
    expect((await financialsRow(world.financialsId)).paidAmountCents).toBeNull();
  });

  it("REPLAYS a retried batch instead of booking twice", async () => {
    const a = await seedReconWorld({ grossCents: 11_000, receivedCents: 11_000 });
    const b = await seedReconWorld({ grossCents: 12_000, receivedCents: 12_000 });
    const batchId = `retry-${Date.now()}`;

    const first = await bulk({
      itemIds: [a.itemId, b.itemId],
      typedConfirmationCents: 23_000,
      batchId,
    });
    expect(first.ok && first.succeeded).toBe(2);

    // THE SAME KEY. Each member derives `${batchId}:${itemId}` as its own
    // `requestId`, so each lands on `@@unique([orgId, requestId])` and REPLAYS
    // the receipt it already wrote. The replayed receipt legitimately still says
    // `ok` — it is the stored answer to the same question — so the proof that
    // nothing booked twice is the COMMAND COUNT and the MONEY, not the code.
    const second = await bulk({
      itemIds: [a.itemId, b.itemId],
      typedConfirmationCents: 23_000,
      batchId,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.members.map((m) => m.commandId)).toEqual(
      first.ok ? first.members.map((m) => m.commandId) : []
    );
    // ONE command per card, still — the second batch created nothing.
    expect(await commandsForItem(a.itemId)).toHaveLength(1);
    expect(await commandsForItem(b.itemId)).toHaveLength(1);
    expect((await financialsRow(a.financialsId)).paidAmountCents).toBe(11_000);
    expect((await financialsRow(b.financialsId)).paidAmountCents).toBe(12_000);
  });

  it("ISOLATES a member that THROWS: its siblings commit, it is reported failed, it is untouched", async () => {
    const before = await seedReconWorld({ grossCents: 15_000, receivedCents: 15_000 });
    const explodes = await seedReconWorld({ grossCents: 16_000, receivedCents: 16_000 });
    const after = await seedReconWorld({ grossCents: 17_000, receivedCents: 17_000 });

    // A handler that BLOWS UP inside the effect transaction, for exactly one
    // member. Reached through the executor's own seam, so everything else — the
    // advisory lock, the command create, the membership lock, the CAS, the
    // audit — is the real path on a real database.
    //
    // Not a business refusal: those come back as typed receipts (the skip test
    // above). This is a process fault mid-batch, which is the branch that
    // decides whether a batch is N independent decisions or one fragile chain.
    const bomb = makeThrowingHandler(explodes.itemId);
    const result = await bulk({
      itemIds: [before.itemId, explodes.itemId, after.itemId],
      typedConfirmationCents: 15_000 + 16_000 + 17_000,
      executorOptions: { resolve: bomb.resolve },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.succeeded).toBe(2);
    expect(result.failed).toBe(1);
    expect(result.skipped).toBe(0);

    const byItem = new Map(result.members.map((m) => [m.itemId, m]));
    expect(byItem.get(explodes.itemId)?.outcome).toBe("failed");
    expect(byItem.get(explodes.itemId)?.resultCode).toBe("effect_failed");

    // THE MEMBER BEFORE IT COMMITTED and THE MEMBER AFTER IT STILL RAN. A throw
    // that aborted the loop would leave `after` untouched; a throw that rolled
    // the batch back would leave `before` untouched. Neither happened.
    expect((await financialsRow(before.financialsId)).paidAmountCents).toBe(15_000);
    expect((await financialsRow(after.financialsId)).paidAmountCents).toBe(17_000);

    // THE EXPLODED MEMBER MOVED NOTHING — no money, and its card is still open
    // and decidable rather than stranded in `Processing`. The local lane's
    // one-commit guarantee is what makes that true: the effect, the command row
    // and the audit died together.
    expect((await financialsRow(explodes.financialsId)).paidAmountCents).toBeNull();
    expect((await financialsRow(explodes.financialsId)).invoiceStatus).toBe("Sent");
    expect((await itemRow(explodes.itemId)).state).toBe("Open");
    expect(await commandsForItem(explodes.itemId)).toHaveLength(0);
    expect(bomb.calls).toBe(1);
  });

  it("rethrows a payment cutover refusal instead of reporting member failure", async () => {
    const payment = await seedReconWorld({ grossCents: 16_000, receivedCents: 16_000 });
    const cutover = makeThrowingHandler(
      payment.itemId,
      new PostPaymentError("cutover_pending", "Payment updates are temporarily paused"),
    );

    await expect(bulk({
      itemIds: [payment.itemId],
      typedConfirmationCents: 16_000,
      executorOptions: { resolve: cutover.resolve },
    })).rejects.toMatchObject({ reason: "cutover_pending" });
    expect((await financialsRow(payment.financialsId)).paidAmountCents).toBeNull();
    expect(await commandsForItem(payment.itemId)).toHaveLength(0);
  });

  it("reports invoice-local cutover drift after an earlier member committed", async () => {
    const committed = await seedReconWorld({ grossCents: 18_000, receivedCents: 18_000 });
    const drifted = await seedReconWorld({ grossCents: 19_000, receivedCents: 19_000 });
    const batchId = `cutover-drift-${Date.now()}`;
    const cutover = makeThrowingHandler(
      drifted.itemId,
      new PostPaymentError("cutover_drift", "Invoice payment state drifted from the ledger"),
    );

    const result = await bulk({
      itemIds: [committed.itemId, drifted.itemId],
      typedConfirmationCents: 37_000,
      batchId,
      executorOptions: { resolve: cutover.resolve },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result).toMatchObject({ succeeded: 1, failed: 1, skipped: 0 });
    expect(result.members).toEqual(expect.arrayContaining([
      expect.objectContaining({ itemId: committed.itemId, outcome: "succeeded", resultCode: "ok" }),
      expect.objectContaining({ itemId: drifted.itemId, outcome: "failed", resultCode: "cutover_drift" }),
    ]));
    expect((await financialsRow(committed.financialsId)).paidAmountCents).toBe(18_000);
    expect((await financialsRow(drifted.financialsId)).paidAmountCents).toBeNull();
    expect(await commandsForItem(drifted.itemId)).toHaveLength(0);
    expect(await auditActions(batchId)).toContain("inbox.bulk_approved");
  });

  it("bounds the batch by a HARD member ceiling as well as by dollars", () => {
    // The dollar cap alone does not bound the WORK — a large batch of small
    // cards is cheap in money and expensive in time.
    expect(INBOX_BULK_MAX_ITEMS).toBe(50);
  });
});
