import { z } from "zod";
import prisma from "../db";
import { withOrg } from "../with-org";
import { assertExposureCents } from "./actions/handler-contract";
import type {
  InboxEffectRecord,
  InboxLocalHandler,
  InboxObservation,
  InboxRemoteHandler,
  InboxVerifiedOutcome,
} from "./actions/handler-contract";
import type { InboxActionDefinition } from "./actions/catalog";
import type { RegisteredInboxHandler } from "./actions/handlers";
import { executeInboxAction, type InboxActionInput } from "./executor";
import type { InboxExecutorOptions } from "./executor";
import type { InboxActionResult } from "./action-result";

/**
 * THE HARNESS for the crash matrix — run-scoped seeding, the two FAKE handlers,
 * and the readers. No assertions live here: the claims are in the test files.
 *
 * WHY FAKE HANDLERS AT ALL, when four real ones ship. Because the executor's two
 * most expensive properties belong to actions R6 does not ship:
 *  - the LOCAL MONEY lane (a `Financials` write committing in the same
 *    transaction as its receipt), which R7's handlers will use and which must be
 *    proven BEFORE a dollar depends on it — a lane whose first real execution is
 *    in production is DEFECT_LOG C-20; and
 *  - the REMOTE lane, whose entire justification is an effect that cannot be
 *    rolled back.
 * The fakes write to REAL domain tables (`Financials`, `InboxSignal`) through
 * the REAL executor, on REAL Postgres. Only the business meaning is fake.
 *
 * FIXTURE DISCIPLINE (the `execute-command.db.fixture.ts` precedent): nothing is
 * ever deleted (P6 money triggers refuse the deletes a teardown would need),
 * every id is run-scoped so a crashed run cannot collide with the next, and
 * every statement runs tenant-scoped through `withOrg`.
 */

export const HAS_DB = !!process.env.DATABASE_URL;

/** `withOrg` validates the orgId charset, so the run token stays alphanumeric. */
export const RUN = `inboxr6${process.pid}${Date.now().toString(36)}`;
export const ORG_ID = `org${RUN}`;
export const USER_ID = `user${RUN}`;
export const USER_EMAIL = `owner-${RUN}@jkx.test`;
export const FINGERPRINT = `v1:${"a".repeat(64)}`;

let seq = 0;
const nextId = (prefix: string) => `${prefix}${RUN}${++seq}`;

// ---------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------

export async function openFixture(): Promise<void> {
  await withOrg(ORG_ID, async (tx) => {
    await tx.organization.create({ data: { id: ORG_ID, name: `Inbox R6 ${ORG_ID}` } });
    await tx.user.create({ data: { id: USER_ID, email: USER_EMAIL, name: "Inbox R6 Owner" } });
    await tx.userOrganization.create({
      data: { id: `mem${RUN}`, userId: USER_ID, orgId: ORG_ID, role: "owner", status: "active" },
    });
  });
}

export async function closeFixture(): Promise<void> {
  await prisma.$disconnect();
}

export async function setMembership(role: string, status: string): Promise<void> {
  await withOrg(ORG_ID, (tx) =>
    tx.userOrganization.updateMany({
      where: { orgId: ORG_ID, userId: USER_ID },
      data: { role, status },
    })
  );
}

export interface SeededItem {
  itemId: string;
  loadId: string;
  financialsId: string;
}

/** An item plus the REAL money row the fake money handler writes. */
export async function seedItem(
  over: {
    state?: string;
    version?: number;
    exposureCents?: number | null;
    paidAmountCents?: number | null;
    /** The card class. R7's executor refuses an action whose `appliesToKinds`
     *  does not name it, so a test for a kind-scoped action must seed that
     *  kind — `pipeline.acknowledge_alarm` on a `recon_mark_paid` card is now a
     *  clean `action_not_applicable` refusal, which is the point. */
    kind?: string;
  } = {}
): Promise<SeededItem> {
  const itemId = nextId("item");
  const loadId = nextId("load");
  const financialsId = nextId("fin");
  const exposureCents = over.exposureCents === undefined ? 125_00 : over.exposureCents;

  await withOrg(ORG_ID, async (tx) => {
    await tx.load.create({
      data: {
        id: loadId,
        orgId: ORG_ID,
        status: "Delivered",
        origin: "Newark NJ",
        destination: "Dallas TX",
        customerName: "Fixture Broker",
        vehicleCount: 1,
      },
    });
    // A non-null seed represents payment state that predates the ACC-1 ledger.
    // Stage it only through the operator reconciliation seam after activation.
    if (over.paidAmountCents != null) {
      await tx.$executeRawUnsafe("SET LOCAL app.acc1_reconcile = 'on'");
    }
    await tx.financials.create({
      data: {
        id: financialsId,
        orgId: ORG_ID,
        loadId,
        grossRate: 125_00,
        driverPay: 100_00,
        netProfit: 25_00,
        invoiceStatus: "Sent",
        paidAmountCents: over.paidAmountCents ?? null,
      },
    });
    await tx.inboxItem.create({
      data: {
        id: itemId,
        orgId: ORG_ID,
        threadId: `v1:${ORG_ID}:item:${itemId}`,
        graphKey: "itemGraph",
        graphVersion: "0.0.0-inert",
        sourceType: "financials",
        sourceId: financialsId,
        sourceAgent: "recon",
        sourceChannel: "agent",
        kind: over.kind ?? "recon_mark_paid",
        reasonCode: "exact_match",
        entityType: "Financials",
        entityId: financialsId,
        financialsId,
        loadId,
        proposedBy: "rule",
        priorityRank: 100,
        priorityAt: new Date(),
        sourceFingerprint: FINGERPRINT,
        state: over.state ?? "Open",
        version: over.version ?? 1,
        exposureCents,
        exposureBand: exposureCents === null ? 1 : 0,
        exposureBasis: exposureCents === null ? "none" : "invoice",
      },
    });
  });

  return { itemId, loadId, financialsId };
}

// ---------------------------------------------------------------------------
// Readers
// ---------------------------------------------------------------------------

export function itemRow(itemId: string) {
  return withOrg(ORG_ID, (tx) => tx.inboxItem.findFirstOrThrow({ where: { orgId: ORG_ID, id: itemId } }));
}

export function financialsRow(id: string) {
  return withOrg(ORG_ID, (tx) => tx.financials.findFirstOrThrow({ where: { orgId: ORG_ID, id } }));
}

export function commandsForItem(itemId: string) {
  return withOrg(ORG_ID, (tx) =>
    tx.inboxCommand.findMany({ where: { orgId: ORG_ID, itemId }, orderBy: { createdAt: "asc" } })
  );
}

export function commandByRequestId(requestId: string) {
  return withOrg(ORG_ID, (tx) => tx.inboxCommand.findFirst({ where: { orgId: ORG_ID, requestId } }));
}

export function auditRows(entityId: string) {
  return withOrg(ORG_ID, (tx) =>
    tx.auditLog.findMany({
      where: { orgId: ORG_ID, entityId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { action: true, changes: true },
    })
  );
}

export function auditActions(entityId: string) {
  return withOrg(ORG_ID, (tx) =>
    tx.auditLog
      .findMany({
        where: { orgId: ORG_ID, entityId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { action: true },
      })
      .then((rows) => rows.map((r) => r.action))
  );
}

export function signalCount(streamKey: string) {
  return withOrg(ORG_ID, (tx) => tx.inboxSignal.count({ where: { orgId: ORG_ID, streamKey } }));
}

/** Take the item's send lease away from the running sender, so the renewal CAS
 *  (exact equality) must fail. */
export function stealSendLease(itemId: string, instant: Date) {
  return withOrg(ORG_ID, (tx) =>
    tx.inboxItem.updateMany({
      where: { orgId: ORG_ID, id: itemId },
      data: { sendLeaseExpiresAt: instant },
    })
  );
}

/** Overwrite a command's stored effect record — used to reproduce a receipt that
 *  was REFUSED at write time (too large / not a flat scalar map). */
export function setCommandResultJson(commandId: string, resultJson: string) {
  return withOrg(ORG_ID, (tx) =>
    tx.inboxCommand.updateMany({
      where: { orgId: ORG_ID, id: commandId },
      data: { resultJson },
    })
  );
}

/** Terminalize a command the way the reconciler's never-dispatched branch does,
 *  used to open the TX A → TX A2 window deterministically. */
export function terminalizeCommand(commandId: string) {
  return withOrg(ORG_ID, (tx) =>
    tx.inboxCommand.updateMany({
      where: { orgId: ORG_ID, id: commandId, status: "Processing" },
      data: { status: "Rejected", resultCode: "never_dispatched" },
    })
  );
}

// ---------------------------------------------------------------------------
// FAKE LOCAL MONEY handler
// ---------------------------------------------------------------------------

export const MONEY_ACTION_ID = "fake.book_payment";
export const REMOTE_ACTION_ID = "fake.send_notice";

const moneyArgs = z.object({ financialsId: z.string(), amountCents: z.number().int().min(1) }).strict();

export interface MoneyHandlerControls {
  /** Throw AFTER the money write, inside the same transaction — the strongest
   *  form of "the effect rolls back with everything else". */
  throwAfterWrite: boolean;
  /** Force the read-back to fail to corroborate. */
  forceUnobserved: boolean;
  /** Kill TX 2 — the process-death window between the committed effect and its
   *  observation, which ./reconcile.ts owns. */
  throwOnObserve: boolean;
  executeCalls: number;
  observeCalls: number;
}

export function makeMoneyHandler(): {
  controls: MoneyHandlerControls;
  definition: InboxActionDefinition;
  handler: RegisteredInboxHandler;
} {
  const controls: MoneyHandlerControls = {
    throwAfterWrite: false,
    forceUnobserved: false,
    throwOnObserve: false,
    executeCalls: 0,
    observeCalls: 0,
  };

  const handler: InboxLocalHandler<z.infer<typeof moneyArgs>> = {
    actionId: MONEY_ACTION_ID,
    effectClass: "local",
    summaryKeys: ["financialsId", "paidAmountCents"],
    exposure: (item) => ({
      cents: assertExposureCents(item.exposureCents, "exposureCents"),
      basis: "invoice",
    }),
    async preconditions(tx, orgId, item, args) {
      const row = await tx.financials.findFirst({
        where: { orgId, id: args.financialsId },
        select: { id: true, paidAmountCents: true },
      });
      if (!row) return { outcome: "gone", reason: "the invoice no longer exists" };
      if (row.paidAmountCents !== null) {
        // The LIVE re-derive: the sweep would no longer offer this booking.
        return { outcome: "stale", reason: "the invoice was already paid" };
      }
      void item;
      return { outcome: "fresh", reason: "the invoice is still open" };
    },
    async execute(ctx) {
      controls.executeCalls += 1;
      // This fixture is the executor lane's stand-in for a canonical payment
      // writer. Declare that identity transaction-locally so an activated
      // ACC-1 database exercises the executor's atomicity instead of rejecting
      // the intentionally synthetic Financials write at the rollback fence.
      await ctx.tx.$executeRawUnsafe("SET LOCAL app.acc1_canonical_write = 'on'");
      const updated = await ctx.tx.financials.updateMany({
        where: { orgId: ctx.orgId, id: ctx.args.financialsId, paidAmountCents: null },
        data: { paidAmountCents: ctx.args.amountCents, invoiceStatus: "Paid", paidDate: ctx.now },
      });
      if (updated.count !== 1) throw new Error("fake money effect affected no row");
      if (controls.throwAfterWrite) throw new Error("process died after the money write");
      return {
        effectRef: ctx.args.financialsId,
        summary: { financialsId: ctx.args.financialsId, paidAmountCents: ctx.args.amountCents },
      };
    },
    async observe(tx, orgId, item, record: InboxEffectRecord): Promise<InboxObservation> {
      controls.observeCalls += 1;
      if (controls.throwOnObserve) throw new Error("process died before the observation");
      const expected = record.summary.paidAmountCents;
      const row = await tx.financials.findFirst({
        where: { orgId, id: String(record.summary.financialsId) },
        select: { id: true, paidAmountCents: true },
      });
      const changed =
        !controls.forceUnobserved && row !== null && row.paidAmountCents === expected;
      void item;
      return {
        changed,
        itemState: "Resolved",
        outcomeCode: changed ? "booked_exact_amount" : "booking_not_observed",
        outcomeRef: row?.id ?? null,
        observedState: { paidAmountCents: row?.paidAmountCents ?? null },
      };
    },
  };

  return {
    controls,
    definition: {
      id: MONEY_ACTION_ID,
      version: 1,
      label: "Book payment (fixture)",
      description: "The crash matrix's fake money effect.",
      input: moneyArgs,
      reasonField: null,
      reasonPrompt: null,
      reasonMinLength: null,
      defaultArgs: {},
      requiredRoles: ["owner", "admin"],
      effectClass: "local",
      mutatesMoney: true,
      mutates: ["Financials"],
      // WILDCARD, deliberately. These fakes exist to exercise the executor's
      // LANES (the local money commit, the remote sandwich), not the catalog's
      // kind applicability — which has its own gate in the claim and its own
      // coverage in `recon-money.db.test.ts`. Pinning them to a kind would make
      // every crash-matrix case depend on a fixture detail that has nothing to
      // do with what it is measuring.
      appliesToKinds: "*",
      bulkEligible: true,
      reversible: false,
      compensatingActionId: null,
      invalidates: ["inbox", "inbox:count", "loads"],
      fromStates: ["Open", "Escalated", "Blocked"],
    },
    handler: handler as unknown as RegisteredInboxHandler,
  };
}

// ---------------------------------------------------------------------------
// FAKE REMOTE handler
// ---------------------------------------------------------------------------

const remoteArgs = z.object({ streamKey: z.string() }).strict();

export interface RemoteHandlerControls {
  verified: InboxVerifiedOutcome;
  throwOnExecute: boolean;
  /** Kill TX B AFTER the send — the crash window the `dispatchedAt` stamp
   *  exists to describe. */
  throwOnRecord: boolean;
  /** Terminalize the command from ANOTHER connection while TX B is open, so the
   *  settle CAS loses and `recordOutcome`'s rows must roll back with it. */
  stealCommandDuringRecord: boolean;
  executeCalls: number;
  recordCalls: number;
  /** The item's `sendLeaseExpiresAt` AS THE SENDER SEES IT at send time — the
   *  only moment the renewed lease is observable, since settling clears it. */
  leaseAtSend: Date | null;
}

export function makeRemoteHandler(): {
  controls: RemoteHandlerControls;
  definition: InboxActionDefinition;
  handler: RegisteredInboxHandler;
} {
  const controls: RemoteHandlerControls = {
    verified: "sent",
    throwOnExecute: false,
    throwOnRecord: false,
    stealCommandDuringRecord: false,
    executeCalls: 0,
    recordCalls: 0,
    leaseAtSend: null,
  };

  const handler: InboxRemoteHandler<z.infer<typeof remoteArgs>> = {
    actionId: REMOTE_ACTION_ID,
    effectClass: "remote",
    summaryKeys: ["streamKey"],
    exposure: (item) => ({
      cents: assertExposureCents(item.exposureCents, "exposureCents"),
      basis: "invoice",
    }),
    preconditions: async () => ({ outcome: "fresh", reason: "the notice is still unsent" }),
    async execute(ctx) {
      controls.executeCalls += 1;
      // Captured HERE because this is the only moment the renewed lease exists:
      // settling clears it. A renewal that did not move the instant is invisible
      // anywhere else.
      controls.leaseAtSend = (await itemRow(ctx.item.id)).sendLeaseExpiresAt;
      if (controls.throwOnExecute) throw new Error("provider socket closed");
      return {
        effectRef: `notice-${ctx.commandId}`,
        providerAttemptRef: `attempt-${ctx.commandId}`,
        summary: { streamKey: ctx.args.streamKey },
      };
    },
    verifyOutcome: async () => controls.verified,
    /** The "send history" rows — written INSIDE TX B so a lost settle CAS rolls
     *  them back. An event without a status flip is fabricated history. */
    async recordOutcome(tx, ctx) {
      controls.recordCalls += 1;
      await tx.inboxSignal.create({
        data: {
          orgId: ctx.orgId,
          streamKey: ctx.args.streamKey,
          bucketStart: new Date(Date.UTC(2026, 7, 19, 12)),
          observedCount: 1,
        },
      });
      if (controls.throwOnRecord) throw new Error("process died after the send");
      if (controls.stealCommandDuringRecord) {
        // A DIFFERENT connection commits a terminal status while TX B is still
        // open. TX B holds no lock on the command row yet, so this succeeds —
        // and the settle CAS below will then match zero rows.
        await terminalizeCommand(ctx.commandId);
      }
    },
    async observe(tx, orgId, item, record): Promise<InboxObservation> {
      const count = await tx.inboxSignal.count({
        where: { orgId, streamKey: String(record.summary.streamKey) },
      });
      void item;
      return {
        changed: count > 0,
        itemState: "Resolved",
        outcomeCode: count > 0 ? "sent" : "send_not_observed",
        outcomeRef: record.effectRef,
        observedState: { events: count },
      };
    },
  };

  return {
    controls,
    definition: {
      id: REMOTE_ACTION_ID,
      version: 1,
      label: "Send notice (fixture)",
      description: "The crash matrix's fake irreversible send.",
      input: remoteArgs,
      reasonField: null,
      reasonPrompt: null,
      reasonMinLength: null,
      defaultArgs: {},
      requiredRoles: ["owner", "admin"],
      effectClass: "remote",
      mutatesMoney: false,
      mutates: ["InboxSignal"],
      appliesToKinds: "*",
      bulkEligible: false,
      reversible: false,
      compensatingActionId: null,
      invalidates: ["inbox", "inbox:count", "ar-follow-ups"],
      fromStates: ["Open", "Escalated", "Blocked"],
    },
    handler: handler as unknown as RegisteredInboxHandler,
  };
}

// ---------------------------------------------------------------------------
// The resolve seam + a caller
// ---------------------------------------------------------------------------

export function fakeResolve(
  entries: readonly { definition: InboxActionDefinition; handler: RegisteredInboxHandler }[]
) {
  return (actionId: string) => {
    const found = entries.find((e) => e.definition.id === actionId);
    return found
      ? ({ ok: true, definition: found.definition, handler: found.handler } as const)
      : ({ ok: false, code: "action_unknown" } as const);
  };
}

/** One logical clock per test run. A calendar literal made the reconciler
 * fixtures stop finding commands as soon as the database clock passed it. */
export const NOW = new Date();

/** Narrow the result union to the branches that carry a `reason`, so a test can
 *  assert WHY a refusal happened without an `as` cast. Returns `""` for the
 *  branches that legitimately have none — which itself fails a `toMatch`. */
export function refusalReason(result: InboxActionResult): string {
  return result.outcome === "rejected" || result.outcome === "failed" || result.outcome === "unknown"
    ? result.reason
    : "";
}

export function act(
  over: Partial<InboxActionInput> & { itemId: string; actionId: string; requestId: string },
  options: InboxExecutorOptions
) {
  const input: InboxActionInput = {
    orgId: ORG_ID,
    actor: {
      orgId: ORG_ID,
      userId: USER_ID,
      email: USER_EMAIL,
      role: "owner",
      channel: "web",
      clientId: null,
      grantId: null,
    },
    expectedVersion: 1,
    expectedFingerprint: FINGERPRINT,
    args: {},
    now: NOW,
    ...over,
  };
  return executeInboxAction(input, options);
}
