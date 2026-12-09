import { describe, it, expect, vi, beforeEach } from "vitest";

type PaymentSyncResult = {
  checked: number;
  markedPaid: number;
  failed: number;
};

type MonitoredExecution = {
  result: Response;
  summary: Readonly<
    Record<string, string | number | boolean | null | undefined>
  >;
  failed?: boolean;
};

const mocks = vi.hoisted(() => ({
  syncPaymentsFromQbo:
    vi.fn<(orgId: string) => Promise<PaymentSyncResult>>(),
  monitorCron:
    vi.fn<
      (
        monitorSlug: string,
        execute: () => Promise<MonitoredExecution>
      ) => Promise<Response>
    >(),
  monitoredExecutions: [] as MonitoredExecution[],
}));

/**
 * sync-qbo cron — Phase C consumer-sweep regression pin. The invoice-PUSH
 * selection (which Financials rows to push to QBO) used to filter on
 * invoiceStatus="Invoiced" ALONE. Once the daily billing cron auto-derives
 * "Overdue", a past-due UNPUSHED invoice carries "Overdue" instead of "Invoiced" —
 * an "Invoiced"-only filter would silently DROP those rows from the QBO push. This
 * test captures the WHERE the route sends to financials.findMany and proves it now
 * uses the billed-unpaid set (Invoiced|Sent|Overdue), still gated by qboDocId:null.
 *
 * We mock the module seams so GET reaches the selection without a live DB or real
 * QBO: auth forced open, QBO "configured", one connected org (realmId present), and
 * every push/pull/expense/class helper stubbed to a no-op. withOrg runs its
 * callback with a fake tx whose orgConfig.findUnique returns a realm and whose
 * financials/settlement findMany record their WHERE and return [].
 */

vi.mock("@/lib/timing-safe", () => ({ bearerMatches: () => true, safeEqual: () => true }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/qbo/client", () => ({
  isQboConfigured: () => true,
  QBO_KEYS: { realmId: "qbo.realmId" },
}));
vi.mock("@/lib/qbo/invoice-sync", () => ({
  pushInvoiceToQbo: vi.fn().mockResolvedValue({ ok: true, skipped: false }),
  shouldAttemptPush: () => true,
  syncPaymentsFromQbo: mocks.syncPaymentsFromQbo,
}));
vi.mock("@/lib/qbo/bill-sync", () => ({
  pushSettlementBillToQbo: vi.fn().mockResolvedValue({ ok: true, skipped: false }),
}));
vi.mock("@/lib/qbo/pnl-sync", () => ({
  syncQboExpenses: vi.fn().mockResolvedValue({ pulled: 0, failed: 0 }),
}));
vi.mock("@/lib/qbo/class-sync", () => ({ ensureTruckClasses: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/qbo/sync-health", () => ({ QBO_MAX_ATTEMPTS: 5 }));
vi.mock("@/lib/cron-monitor", () => ({ monitorCron: mocks.monitorCron }));

const orgFindMany = vi.fn();
vi.mock("@/lib/db", () => ({
  default: { organization: { findMany: (...a: unknown[]) => orgFindMany(...a) } },
}));

// Capture the financials.findMany WHERE for the assertion.
const finFindMany = vi.fn();
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) =>
    fn({
      orgConfig: { findUnique: async () => ({ value: "realm-123" }) },
      financials: { findMany: (...a: unknown[]) => finFindMany(...a) },
      settlement: { findMany: async () => [] },
    }),
}));

import { GET } from "./route";

function req(): Request {
  return new Request("https://x.test/api/cron/sync-qbo", {
    headers: { authorization: "Bearer whatever" },
  });
}

beforeEach(() => {
  orgFindMany.mockReset().mockResolvedValue([{ id: "orgA" }]);
  finFindMany.mockReset().mockResolvedValue([]);
  mocks.syncPaymentsFromQbo.mockReset().mockResolvedValue({
    checked: 0,
    markedPaid: 0,
    failed: 0,
  });
  mocks.monitoredExecutions.length = 0;
  mocks.monitorCron.mockReset().mockImplementation(async (_slug, execute) => {
    const execution = await execute();
    mocks.monitoredExecutions.push(execution);
    return execution.result;
  });
  process.env.CRON_JOB_KEY = "test-secret";
});

describe("sync-qbo invoice-push selection (Phase C consumer sweep)", () => {
  it("selects invoiceStatus in [Invoiced, Sent, Overdue] with qboDocId:null", async () => {
    await GET(req() as never);
    expect(finFindMany).toHaveBeenCalled();
    const where = (finFindMany.mock.calls[0][0] as { where: Record<string, unknown> }).where;
    expect(where.invoiceStatus).toEqual({ in: ["Invoiced", "Sent", "Overdue"] });
    expect(where.qboDocId).toBe(null);
  });

  it("EXCLUDES COD via a positive load-relation predicate (owner rule, adversarial FIX B)", async () => {
    // OWNER RULE (locked): a COD load is never invoiced (cash at delivery) so it is
    // never pushed to QBO as a receivable. Positive paymentMethod="BILL" through the
    // required Financials→Load relation — same C-1-safe style as the billing cron's
    // Overdue promote. Defense in depth behind the loads route's cross-field guard.
    await GET(req() as never);
    const where = (finFindMany.mock.calls[0][0] as { where: Record<string, unknown> }).where;
    expect(where.load).toEqual({ paymentMethod: "BILL" });
  });
});

describe("sync-qbo payment read-back monitoring", () => {
  it("aggregates per-org failures and marks the monitored run failed", async () => {
    orgFindMany.mockResolvedValue([{ id: "orgA" }, { id: "orgB" }]);
    mocks.syncPaymentsFromQbo
      .mockResolvedValueOnce({ checked: 3, markedPaid: 1, failed: 1 })
      .mockResolvedValueOnce({ checked: 2, markedPaid: 2, failed: 0 });

    const response = await GET(req() as never);

    expect(await response.json()).toMatchObject({
      orgs: 2,
      paidChecked: 5,
      paidMarked: 3,
      paidFailed: 1,
    });
    expect(mocks.monitoredExecutions).toHaveLength(1);
    expect(mocks.monitoredExecutions[0]).toMatchObject({
      failed: true,
      summary: {
        orgs: 2,
        paidChecked: 5,
        paidMarked: 3,
        paidFailed: 1,
        orgErrors: 0,
      },
    });
  });
});
