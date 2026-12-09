import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Billing cron — Phase C Overdue date-sync audit trail. Pins:
 *  - the cron runs BOTH financials.updateMany writes per org: the PROMOTE
 *    (deriveOverdueUpdate: billed+unpaid+past-due → "Overdue") and the DEMOTE
 *    (deriveOverdueDemoteUpdate: Overdue+unpaid+no-longer-past-due → "Sent" —
 *    the snooze/dueDate-edit un-strander, review FIX D),
 *  - it writes ONE "billing.overdue_derived" AuditLog row per org ONLY when
 *    either write changed rows, carrying { promoted, demoted }, with the system
 *    "cron" actor — including when ONLY the demote changed rows,
 *  - it writes NO audit row when both counts are 0,
 *  - the response surfaces both counts per org.
 *
 * Same vi.mock seam idiom as retention/route.test.ts. We drive withOrg's callback
 * with a per-org fake tx recording updateMany + auditLog.create; the AR-snapshot
 * writer and all notification I/O are stubbed so only the derive/audit path runs.
 * DISPATCHER/email env is left unset so no email/Telegram is attempted.
 */

vi.mock("@/lib/timing-safe", () => ({ bearerMatches: () => true, safeEqual: () => true }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
const monitorExecutionMock = vi.fn();
vi.mock("@/lib/cron-monitor", () => ({
  monitorCron: async (
    _slug: string,
    execute: () => Promise<{
      result: Response;
      failed?: boolean;
      summary: Record<string, string | number | boolean | null | undefined>;
    }>
  ) => {
    const execution = await execute();
    monitorExecutionMock(execution);
    return execution.result;
  },
}));
// sendEmail now returns { ok, messageId } (R1) — the cron reads .ok. Named handle
// (lazy ref, same idiom as orgFindMany) so the delivery-accounting tests can
// assert on it, and so "no customer ever gets mail from this cron" is checkable.
const sendEmailMock = vi.fn().mockResolvedValue({ ok: true, messageId: null });
const emailDeliveryReadinessMock = vi.fn().mockReturnValue({ ready: true });
vi.mock("@/lib/email", () => ({
  sendEmail: (...a: unknown[]) => sendEmailMock(...a),
  emailDeliveryReadiness: (...a: unknown[]) => emailDeliveryReadinessMock(...a),
}));
const dailyDigestMock = vi.fn().mockResolvedValue("");
const overdueRowsMock = vi.fn().mockResolvedValue([]);
vi.mock("@/lib/telegram/reports", () => ({
  dailyDigest: (...a: unknown[]) => dailyDigestMock(...a),
  overdueRows: (...a: unknown[]) => overdueRowsMock(...a),
}));
const isDigestEnabledMock = vi.fn().mockResolvedValue(false);
vi.mock("@/lib/telegram/settings", () => ({ isDigestEnabled: (...a: unknown[]) => isDigestEnabledMock(...a) }));
// NOTE: @/lib/delivery-prefs is deliberately NOT mocked here — this cron no
// longer imports it. The legacy per-broker dunning loop and its opt-in gate were
// deleted 2026-08-04 (§23 Decision 3, lever 2, signed).
// AR-snapshot writer is exercised by its own test; here it's a no-op.
vi.mock("@/lib/ar-snapshot", () => ({ captureAndPersistArSnapshot: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/prisma-errors", () => ({ isUniqueViolation: () => false }));
// R11: the digest's agent section reads the INBOX now. `pendingProposalsForDigest`
// (and the five tappable Approve/Dismiss cards it fed) are gone with
// `ar-agent/execute.ts`; the digest still REPORTS how many decisions are waiting
// and what they are worth, it just no longer offers to make them from a chat id
// (DEFECT_LOG C-6 — see `telegram/agent-digest.ts`'s header).
const inboxSummaryMock = vi
  .fn()
  .mockResolvedValue({ open: 0, pricedCents: 0, unpriced: 0 });
vi.mock("@/lib/telegram/agent-digest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/telegram/agent-digest")>();
  return {
    ...actual,
    readInboxDigestSummary: (...a: unknown[]) => inboxSummaryMock(...a),
  };
});
const runArAgentMock = vi.fn().mockResolvedValue({ skipped: true });
vi.mock("@/lib/ar-agent/run", () => ({
  runArAgentForOrg: (...a: unknown[]) => runArAgentMock(...a),
}));

const orgFindMany = vi.fn();
vi.mock("@/lib/db", () => ({
  default: { organization: { findMany: (...a: unknown[]) => orgFindMany(...a) } },
}));

// withOrg seam: a fake tx recording updateMany + auditLog.create. updateMany
// routes its returned count by the write's TARGET status (data.invoiceStatus:
// "Overdue" = the promote, "Sent" = the demote) so the two set-based writes can
// be given independent counts. load.findMany returns [] (no digest work).
const updateMany = vi.fn();
const auditCreate = vi.fn();
// load.findMany handle (lazy ref) — defaults to [] (no digest work); blocks that
// need a past-due row override it with the fixture. Reset in beforeEach.
const withOrgLoadFindMany = vi.fn().mockResolvedValue([]);
let promoteCount = 0;
let demoteCount = 0;
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) =>
    fn({
      notificationLog: { create: async () => ({}), createMany: async () => ({ count: 1 }) },
      financials: {
        updateMany: (arg: { data: { invoiceStatus: string } }) => {
          updateMany(arg);
          const count = arg.data.invoiceStatus === "Overdue" ? promoteCount : demoteCount;
          return Promise.resolve({ count });
        },
      },
      auditLog: { create: (...a: unknown[]) => auditCreate(...a) },
      load: { findMany: (...a: unknown[]) => withOrgLoadFindMany(...a) },
    }),
}));

import { GET } from "./route";

function req(): Request {
  return new Request("https://x.test/api/cron/billing", {
    headers: { authorization: "Bearer whatever" },
  });
}

const pastDueLoad = {
  id: "load1",
  loadNumber: 5001,
  customerName: "Acme Brokerage",
  status: "Delivered",
  paymentMethod: "BILL",
  dates: null,
  financials: {
    grossRate: 250000, // integer cents
    invoiceStatus: "Overdue",
    // 30 days in the past — deterministic (no Date.now dependency in the assert).
    dueDate: new Date("2020-01-01T00:00:00Z"),
  },
  // No `customer` relation: the cron stopped selecting it when the legacy dunning
  // loop was deleted. A broker email must not be reachable from this code path.
};

const fetchMock = vi.fn();

beforeEach(() => {
  orgFindMany.mockReset().mockResolvedValue([{ id: "orgA" }]);
  monitorExecutionMock.mockReset();
  updateMany.mockReset();
  auditCreate.mockReset().mockResolvedValue({});
  sendEmailMock.mockClear().mockResolvedValue({ ok: true, messageId: null });
  emailDeliveryReadinessMock.mockReset().mockReturnValue({ ready: true });
  dailyDigestMock.mockReset().mockResolvedValue("");
  overdueRowsMock.mockReset().mockResolvedValue([]);
  isDigestEnabledMock.mockReset().mockResolvedValue(false);
  inboxSummaryMock.mockReset().mockResolvedValue({ open: 0, pricedCents: 0, unpriced: 0 });
  runArAgentMock.mockReset().mockResolvedValue({ skipped: true });
  withOrgLoadFindMany.mockReset().mockResolvedValue([]);
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  promoteCount = 0;
  demoteCount = 0;
  process.env.CRON_JOB_KEY = "test-secret";
  delete process.env.BILLING_NOTIFY_EMAIL;
  delete process.env.DISPATCHER_CHAT_ID;
  delete process.env.TELEGRAM_BOT_TOKEN;
});

describe("billing cron — Overdue two-way date-sync (Phase C)", () => {
  it("runs BOTH writes: promote (Invoiced|Sent + unpaid + lt today → Overdue) then demote (Overdue + unpaid + null-or-gte-today → Sent)", async () => {
    promoteCount = 2;
    await GET(req() as never);
    expect(updateMany).toHaveBeenCalledTimes(2);

    const promote = updateMany.mock.calls[0][0] as {
      where: { orgId: string; invoiceStatus: { in: string[] }; paidDate: null; dueDate: { lt: Date } };
      data: { invoiceStatus: string };
    };
    expect(promote.where.orgId).toBe("orgA");
    expect(promote.where.invoiceStatus).toEqual({ in: ["Invoiced", "Sent"] });
    expect(promote.where.paidDate).toBe(null);
    expect(promote.where.dueDate.lt).toBeInstanceOf(Date);
    expect(promote.data).toEqual({ invoiceStatus: "Overdue" });

    const demote = updateMany.mock.calls[1][0] as {
      where: { orgId: string; invoiceStatus: string; paidDate: null; OR: Array<Record<string, unknown>> };
      data: { invoiceStatus: string };
    };
    expect(demote.where.orgId).toBe("orgA");
    expect(demote.where.invoiceStatus).toBe("Overdue");
    expect(demote.where.paidDate).toBe(null);
    expect(demote.where.OR).toEqual([{ dueDate: null }, { dueDate: { gte: expect.any(Date) } }]);
    expect(demote.data).toEqual({ invoiceStatus: "Sent" });

    // Both halves read the SAME frozen boundary instant.
    const lt = promote.where.dueDate.lt;
    const gte = (demote.where.OR[1] as { dueDate: { gte: Date } }).dueDate.gte;
    expect(gte.getTime()).toBe(lt.getTime());
  });

  it("writes ONE billing.overdue_derived audit row with { promoted, demoted } when either count > 0", async () => {
    promoteCount = 3;
    demoteCount = 1;
    await GET(req() as never);
    expect(auditCreate).toHaveBeenCalledTimes(1);
    const data = (auditCreate.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(data.action).toBe("billing.overdue_derived");
    expect(data.entityType).toBe("Organization");
    expect(data.entityId).toBe("orgA");
    expect(data.userId).toBe("system:cron");
    expect(data.role).toBe("system");
    const changes = String(data.changes);
    expect(changes).toContain('"promoted":3');
    expect(changes).toContain('"demoted":1');
  });

  it("audits when ONLY the demote changed rows (the snooze-day run)", async () => {
    promoteCount = 0;
    demoteCount = 2;
    await GET(req() as never);
    expect(auditCreate).toHaveBeenCalledTimes(1);
    const changes = String((auditCreate.mock.calls[0][0] as { data: Record<string, unknown> }).data.changes);
    expect(changes).toContain('"promoted":0');
    expect(changes).toContain('"demoted":2');
  });

  it("writes NO audit row when both writes changed 0 rows", async () => {
    await GET(req() as never);
    expect(updateMany).toHaveBeenCalledTimes(2);
    expect(auditCreate).not.toHaveBeenCalled();
  });

  it("surfaces overdueDerived AND overdueDemoted in the per-org result", async () => {
    promoteCount = 4;
    demoteCount = 1;
    const res = await GET(req() as never);
    const body = (await res.json()) as { results: Array<{ overdueDerived?: number; overdueDemoted?: number }> };
    expect(body.results[0].overdueDerived).toBe(4);
    expect(body.results[0].overdueDemoted).toBe(1);
  });
});

/**
 * §23 Decision 3, lever 2 (signed 2026-08-04, "delete outright"): the legacy
 * per-broker "Past-due invoice reminder" send loop is GONE from this cron, along
 * with the opt-in `dunning_emails:<orgId>` toggle that gated it. It was a second,
 * weaker broker-email path outside the AR agent — no ladder, no cap, no cooldown.
 *
 * These are the regression pins for the deletion. They are written against the
 * strongest observable fact available at this seam: with a past-due BILL load in
 * hand and NO operator digest configured (BILLING_NOTIFY_EMAIL unset), the cron
 * must make zero sendEmail calls, and must not even READ the broker's address.
 */
describe("billing cron — legacy dunning loop is deleted (§23 lever 2)", () => {
  beforeEach(() => {
    // Point the shared withOrg fake tx's load.findMany at our past-due fixture for
    // THIS block only. reports/digest reads still return [] via their own mocks.
    withOrgLoadFindMany.mockResolvedValue([pastDueLoad]);
  });

  it("sends NO email at all for a past-due load when only the broker could be a recipient", async () => {
    // BILLING_NOTIFY_EMAIL is unset (beforeEach), so a per-broker reminder would
    // be the ONLY possible sendEmail call. Zero calls = the loop is really gone,
    // not merely defaulted off.
    await GET(req() as never);
    expect(sendEmailMock).not.toHaveBeenCalled();
  });

  it("reports no dunning counters in the per-org result", async () => {
    const res = await GET(req() as never);
    const body = (await res.json()) as { results: Array<Record<string, unknown>>; };
    expect(body.results[0]).not.toHaveProperty("dunningSent");
    expect(body.results[0]).not.toHaveProperty("dunningSkipped");
    // Still flags the past-due load for the OPERATOR — the digest side is intact.
    expect(body.results[0].flagged).toBe(1);
    expect(body.results[0].red).toBe(1);
  });

  it("does not even select the customer relation (no broker address reaches this code path)", async () => {
    await GET(req() as never);
    const arg = withOrgLoadFindMany.mock.calls[0][0] as { include?: Record<string, unknown> };
    expect(arg.include).toEqual({ financials: true });
    expect(arg.include).not.toHaveProperty("customer");
  });
});

describe("billing cron — delivery failure accounting", () => {
  it("treats intentional company suppression as a skip and keeps monitoring healthy", async () => {
    process.env.BILLING_NOTIFY_EMAIL = "billing-ops@example.com";
    withOrgLoadFindMany.mockResolvedValue([pastDueLoad]);
    emailDeliveryReadinessMock.mockReturnValue({ ready: false, code: "EMAIL_DISABLED_FOR_ORG", message: "Off" });
    const body = await (await GET(req() as never)).json();
    expect(emailDeliveryReadinessMock).toHaveBeenCalledWith("orgA");
    expect(sendEmailMock).not.toHaveBeenCalled();
    expect(body.deliveries).toEqual({ attempted: 0, failed: 0 });
    expect(body.results[0]).toMatchObject({ emailed: false, deliveryAttempted: 0, deliveryFailed: 0 });
    expect(runArAgentMock).toHaveBeenCalledWith("orgA", expect.any(Date));
    expect(monitorExecutionMock.mock.calls[0][0].failed).toBe(false);
  });

  function expectFailedMonitor(attempted: number, failed: number): void {
    const execution = monitorExecutionMock.mock.calls[0][0] as {
      failed?: boolean;
      summary: Record<string, unknown>;
    };
    expect(execution.failed).toBe(true);
    expect(execution.summary).toMatchObject({
      deliveryAttempted: attempted,
      deliveryFailed: failed,
    });
    expect(JSON.stringify(execution.summary)).not.toContain("acme.example");
  }

  it("counts an internal email ok:false result and fails the monitor execution", async () => {
    process.env.BILLING_NOTIFY_EMAIL = "billing-ops@example.com";
    withOrgLoadFindMany.mockResolvedValue([pastDueLoad]);
    sendEmailMock.mockResolvedValue({ ok: false, messageId: null });

    const res = await GET(req() as never);
    const body = (await res.json()) as {
      deliveries: { attempted: number; failed: number };
      results: Array<{ emailed: boolean; deliveryAttempted: number; deliveryFailed: number }>;
    };

    expect(sendEmailMock).toHaveBeenCalledTimes(1);
    expect(sendEmailMock).toHaveBeenCalledWith("billing-ops@example.com", expect.any(String), expect.any(String), { orgId: "orgA" });
    expect(body.deliveries).toEqual({ attempted: 1, failed: 1 });
    expect(body.results[0]).toMatchObject({
      emailed: false,
      deliveryAttempted: 1,
      deliveryFailed: 1,
    });
    expectFailedMonitor(1, 1);
  });

  it("rejects and counts an initial Telegram non-2xx response", async () => {
    process.env.DISPATCHER_CHAT_ID = "chat-1";
    process.env.TELEGRAM_BOT_TOKEN = "token-1";
    isDigestEnabledMock.mockResolvedValue(true);
    fetchMock.mockResolvedValue(new Response(null, { status: 500 }));

    const res = await GET(req() as never);
    const body = (await res.json()) as {
      deliveries: { attempted: number; failed: number };
      results: Array<{ pushed: boolean; deliveryAttempted: number; deliveryFailed: number }>;
    };

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body.deliveries).toEqual({ attempted: 1, failed: 1 });
    expect(body.results[0]).toMatchObject({
      pushed: false,
      deliveryAttempted: 1,
      deliveryFailed: 1,
    });
    expectFailedMonitor(1, 1);
  });

  it("rejects and counts a non-ok Telegram retry after 429", async () => {
    process.env.DISPATCHER_CHAT_ID = "chat-1";
    process.env.TELEGRAM_BOT_TOKEN = "token-1";
    isDigestEnabledMock.mockResolvedValue(true);
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ parameters: { retry_after: 0 } }), {
          status: 429,
          headers: { "Content-Type": "application/json" },
        })
      )
      .mockResolvedValueOnce(new Response(null, { status: 503 }));

    const res = await GET(req() as never);
    const body = (await res.json()) as {
      deliveries: { attempted: number; failed: number };
      results: Array<{ pushed: boolean; deliveryAttempted: number; deliveryFailed: number }>;
    };

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(body.deliveries).toEqual({ attempted: 1, failed: 1 });
    expect(body.results[0]).toMatchObject({
      pushed: false,
      deliveryAttempted: 1,
      deliveryFailed: 1,
    });
    expectFailedMonitor(1, 1);
  });
});
