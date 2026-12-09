/**
 * QBO invoice-sync — unit tests for the launch-gate push/read-back semantics
 * (audit #13 double-push, #21 fabricated-Paid, #22 zero-gross + ItemRef).
 *
 * Seam: the module talks to QBO through qboFetch (@/lib/qbo/client), to the DB
 * through withOrg (@/lib/with-org), and reads/writes the cached ItemRef through
 * @/lib/org-config. We mock all three (plus @/lib/observe so a captured error
 * never actually reaches Sentry), and drive withOrg's callback with a fake tx so
 * the update paths execute and we can assert on the data written — mirroring the
 * vi.mock seam pattern in customer.test.ts / oauth-state.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// --- QBO transport seam -----------------------------------------------------
const qboFetch = vi.fn();
vi.mock("@/lib/qbo/client", () => ({
  qboFetch: (...a: unknown[]) => qboFetch(...a),
}));

// --- Per-org config seam (ItemRef cache) ------------------------------------
const getOrgConfig = vi.fn();
const setOrgConfig = vi.fn();
vi.mock("@/lib/org-config", () => ({
  getOrgConfig: (...a: unknown[]) => getOrgConfig(...a),
  setOrgConfig: (...a: unknown[]) => setOrgConfig(...a),
}));

// --- Observability seam (swallow so nothing reaches Sentry) -----------------
const captureError = vi.fn();
vi.mock("@/lib/observe", () => ({
  captureError: (...a: unknown[]) => captureError(...a),
}));

// --- Class-sync seam (P2-2): invoice-sync now calls ensureDriverClass when the
// load has a driver. Mock it so Class resolution is controllable. Default = null
// (fail-soft / non-Plus / no driver) — the invoice push must be unchanged then.
const ensureDriverClass = vi.fn();
vi.mock("@/lib/qbo/class-sync", () => ({
  ensureDriverClass: (...a: unknown[]) => ensureDriverClass(...a),
}));

// --- Retry-backoff seam (P2-4): the error path calls recordPushFailure to bump
// the consecutive-failure counter + stamp the backoff. Mock it so we assert the
// wiring (entity/id) without needing its own DB shape here. Default = resolved.
const recordPushFailure = vi.fn();
vi.mock("@/lib/qbo/sync-health", () => ({
  recordPushFailure: (...a: unknown[]) => recordPushFailure(...a),
}));

const approvedInvoiceAccessorials = vi.fn();
vi.mock("@/lib/revenue/accessorials", () => ({
  approvedInvoiceAccessorials: (...a: unknown[]) => approvedInvoiceAccessorials(...a),
}));

// --- DB seam: withOrg(orgId, fn) runs fn with a fake tx ---------------------
// Each test primes financials.findFirst / findMany; every .update is recorded.
const finFindFirst = vi.fn();
const finFindMany = vi.fn();
const finUpdate = vi.fn();
const finUpdateMany = vi.fn();
const auditCreate = vi.fn();
const qboGateQuery = vi.fn(async (...args: unknown[]) => {
  void args;
  return [{ enabled: true }];
});
const qboCanonicalMarker = vi.fn(async (...args: unknown[]) => {
  void args;
  return 0;
});
let latestFindManyRows: Array<Record<string, unknown>> = [];
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) =>
    fn({
      $queryRaw: vi.fn(async (_strings: TemplateStringsArray, id: string) => [{ id }]),
      $queryRawUnsafe: (...a: unknown[]) => qboGateQuery(...a),
      $executeRawUnsafe: (...a: unknown[]) => qboCanonicalMarker(...a),
      financials: {
        findFirst: async (...a: unknown[]) => {
          const configured = await finFindFirst(...a);
          if (configured !== undefined) return configured;
          const query = a[0] as { where?: { id?: string } };
          const candidate = latestFindManyRows.find((row) => row.id === query.where?.id);
          const candidateLoad = candidate?.load as Record<string, unknown> | undefined;
          return candidate === undefined
            ? null
            : {
                invoiceStatus: "Sent",
                paidDate: null,
                paymentReference: null,
                ...candidate,
                load: {
                  status: "Delivered",
                  customerId: null,
                  paymentMethod: "BILL",
                  ...candidateLoad,
                },
              };
        },
        findMany: async (...a: unknown[]) => {
          const rows = await finFindMany(...a) as Array<Record<string, unknown>>;
          latestFindManyRows = rows;
          return rows;
        },
        update: (...a: unknown[]) => finUpdate(...a),
        updateMany: (...a: unknown[]) => finUpdateMany(...a),
      },
      invoicePayment: { count: vi.fn(async () => 0) },
      // P1 audit-trail: syncPaymentsFromQbo now writes an AuditLog row inside the
      // SAME per-row mark-paid tx. Expose auditLog.create so the real logAction
      // (not mocked) lands here and tests can assert on the recorded action.
      auditLog: { create: (...a: unknown[]) => auditCreate(...a) },
    }),
}));

import {
  pushInvoiceToQbo,
  qboInvoiceLooksPaid,
  qboInvoiceCollectedWithFee,
  shouldAttemptPush,
} from "./invoice-sync";

beforeEach(() => {
  qboFetch.mockReset();
  getOrgConfig.mockReset();
  setOrgConfig.mockReset();
  captureError.mockReset();
  finFindFirst.mockReset();
  finFindMany.mockReset();
  finUpdate.mockReset();
  ensureDriverClass.mockReset();
  ensureDriverClass.mockResolvedValue(null); // default: no Class (fail-soft / non-Plus)
  recordPushFailure.mockReset();
  recordPushFailure.mockResolvedValue(1);
  approvedInvoiceAccessorials.mockReset();
  approvedInvoiceAccessorials.mockResolvedValue([]);
  finUpdateMany.mockReset();
  finUpdateMany.mockResolvedValue({ count: 1 });
  latestFindManyRows = [];
  qboGateQuery.mockClear();
  qboCanonicalMarker.mockClear();
  auditCreate.mockReset();
  auditCreate.mockResolvedValue({});
  finUpdate.mockResolvedValue({});
  setOrgConfig.mockResolvedValue({});
});

// A minimal Financials+load row shaped like pushInvoiceToQbo's include.
function finRow(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "fin_cuid_123",
    orgId: "org1",
    grossRate: 100000, // $1000.00 in cents
    invoiceAccessorialCents: 0,
    qboDocId: null,
    qboStatus: null,
    invoiceNumber: null,
    load: {
      customerName: "TMC Logistics",
      origin: "Dallas",
      destination: "Chicago",
      loadNumber: "L-42",
    },
    ...over,
  };
}

// ---------------------------------------------------------------------------
describe("qboInvoiceLooksPaid — payment truth predicate (#21)", () => {
  it("PAID: real total, zero balance", () => {
    expect(qboInvoiceLooksPaid({ TotalAmt: 100, Balance: 0 })).toBe(true);
  });
  it("NOT paid: voided invoice zeroes TotalAmt (total 0, balance 0)", () => {
    expect(qboInvoiceLooksPaid({ TotalAmt: 0, Balance: 0 })).toBe(false);
  });
  it("NOT paid: missing Balance must not read as collected", () => {
    expect(qboInvoiceLooksPaid({ TotalAmt: 100 })).toBe(false);
  });
  it("NOT paid: missing TotalAmt (no evidence of a real invoice)", () => {
    expect(qboInvoiceLooksPaid({ Balance: 0 })).toBe(false);
  });
  it("PAID: float residue balance 0.004999 rounds to 0 cents when total > 0", () => {
    expect(qboInvoiceLooksPaid({ TotalAmt: 100, Balance: 0.004999 })).toBe(true);
  });
  it("NOT paid: a real 0.01 balance is still owed", () => {
    expect(qboInvoiceLooksPaid({ TotalAmt: 100, Balance: 0.01 })).toBe(false);
  });
  it("NOT paid: both missing", () => {
    expect(qboInvoiceLooksPaid({})).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe("qboInvoiceCollectedWithFee — factoring short-pay tolerance (P0-2)", () => {
  // TotalAmt/Balance are DOLLARS (QBO's unit); feePct is a 0–100 percentage.
  const cases: Array<{
    name: string;
    inv: { TotalAmt?: number; Balance?: number };
    feePct: number | null | undefined;
    collected: boolean;
    feeAbsorbedCents: number;
  }> = [
    {
      name: "zero balance, real total → collected exactly (fee 0), even with a feePct set",
      inv: { TotalAmt: 1000, Balance: 0 },
      feePct: 6,
      collected: true,
      feeAbsorbedCents: 0,
    },
    {
      name: "exact fee: 94% paid on $1000 (residual $60 == 6% ceiling) → collected, $60 absorbed",
      inv: { TotalAmt: 1000, Balance: 60 },
      feePct: 6,
      collected: true,
      feeAbsorbedCents: 6000,
    },
    {
      name: "just under the fee: $59.99 residual within 6% of $1000 → collected",
      inv: { TotalAmt: 1000, Balance: 59.99 },
      feePct: 6,
      collected: true,
      feeAbsorbedCents: 5999,
    },
    {
      name: "over the fee: $61 residual exceeds the $60 ceiling → NOT collected (a real short-pay to chase)",
      inv: { TotalAmt: 1000, Balance: 61 },
      feePct: 6,
      collected: false,
      feeAbsorbedCents: 0,
    },
    {
      name: "no feePct (null): a residual balance is NOT collected (exact-zero rule only)",
      inv: { TotalAmt: 1000, Balance: 60 },
      feePct: null,
      collected: false,
      feeAbsorbedCents: 0,
    },
    {
      name: "zero feePct: same as null — no tolerance",
      inv: { TotalAmt: 1000, Balance: 60 },
      feePct: 0,
      collected: false,
      feeAbsorbedCents: 0,
    },
    {
      name: "negative balance (credit/overpayment) is NEVER collected, even under a fee",
      inv: { TotalAmt: 1000, Balance: -20 },
      feePct: 6,
      collected: false,
      feeAbsorbedCents: 0,
    },
    {
      name: "voided invoice (TotalAmt 0) is never collected, even with a residual + fee",
      inv: { TotalAmt: 0, Balance: 0 },
      feePct: 6,
      collected: false,
      feeAbsorbedCents: 0,
    },
    {
      name: "missing Balance (NaN) never reads as collected under a fee",
      inv: { TotalAmt: 1000 },
      feePct: 6,
      collected: false,
      feeAbsorbedCents: 0,
    },
  ];

  for (const c of cases) {
    it(c.name, () => {
      const d = qboInvoiceCollectedWithFee(c.inv, c.feePct);
      expect(d.collected).toBe(c.collected);
      expect(d.feeAbsorbedCents).toBe(c.feeAbsorbedCents);
    });
  }
});

// ---------------------------------------------------------------------------
describe("shouldAttemptPush — cron selection contract (F1/F2 regression)", () => {
  it("attempts ONLY positive-gross rows; qboStatus (incl. NULL) is irrelevant to selection", () => {
    // The cron selects on invoiceStatus+qboDocId only and filters CLIENT-SIDE
    // with this predicate. A WHERE of qboStatus:{not:"Skipped"} would have
    // excluded A too (Prisma emits bare SQL `<>`, which drops NULL rows) —
    // this pins the contract: A (never-pushed NULL status, real gross) is
    // attempted; B (Skipped, $0) and C (NULL status, $0) are skipped on
    // grossRate alone, B's Skipped status irrelevant to selection.
    const rows = [
      { id: "A", qboStatus: null as string | null, grossRate: 50000 },
      { id: "B", qboStatus: "Skipped" as string | null, grossRate: 0 },
      { id: "C", qboStatus: null as string | null, grossRate: 0 },
    ];
    const attempted = rows.filter((r) => shouldAttemptPush(r)).map((r) => r.id);
    expect(attempted).toEqual(["A"]);
  });

  it("attempts a positive invoice face even when the haul line is zero", () => {
    expect(shouldAttemptPush({ grossRate: 0, invoiceAccessorialCents: 5_000 })).toBe(true);
    expect(shouldAttemptPush({ grossRate: -1, invoiceAccessorialCents: 5_000 })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe("pushInvoiceToQbo — zero-gross guard (#22)", () => {
  it("marks $0 gross Skipped and makes NO QBO call", async () => {
    finFindFirst.mockResolvedValue(finRow({ grossRate: 0 }));

    const res = await pushInvoiceToQbo("org1", "fin_cuid_123");

    expect(res.ok).toBe(false);
    expect(res.skipped).toBe(true);
    expect(res.message).toMatch(/Gross is \$0/);
    // Skipped status written, and crucially no network happened.
    expect(finUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: { qboStatus: "Skipped" } })
    );
    expect(qboFetch).not.toHaveBeenCalled();
  });

  it("marks a negative gross Skipped too (never push a negative invoice)", async () => {
    finFindFirst.mockResolvedValue(finRow({ grossRate: -5000 }));
    const res = await pushInvoiceToQbo("org1", "fin_cuid_123");
    expect(res.skipped).toBe(true);
    expect(qboFetch).not.toHaveBeenCalled();
  });

  it("a fixed (grossRate > 0) row that is still Skipped proceeds to push", async () => {
    // Un-orphan path: the guard is grossRate-based, not status-based.
    finFindFirst.mockResolvedValue(finRow({ grossRate: 100000, qboStatus: "Skipped" }));
    getOrgConfig.mockResolvedValue("ITEM-7"); // ItemRef cached
    qboFetch
      .mockResolvedValueOnce({ QueryResponse: { Customer: [{ Id: "CUST-1", DisplayName: "TMC Logistics" }] } })
      .mockResolvedValueOnce({ Invoice: { Id: "QBO-INV-9" } });

    const res = await pushInvoiceToQbo("org1", "fin_cuid_123");

    expect(res.ok).toBe(true);
    expect(res.qboDocId).toBe("QBO-INV-9");
  });
});

// ---------------------------------------------------------------------------
describe("pushInvoiceToQbo — idempotent create + ItemRef (#13, #22)", () => {
  it("includes requestid=<finId> in the invoice POST path AND an ItemRef in the payload", async () => {
    finFindFirst.mockResolvedValue(finRow());
    getOrgConfig.mockResolvedValue("ITEM-7"); // ItemRef already cached
    qboFetch
      // 1) customer lookup → found
      .mockResolvedValueOnce({ QueryResponse: { Customer: [{ Id: "CUST-1", DisplayName: "TMC Logistics" }] } })
      // 2) invoice create
      .mockResolvedValueOnce({ Invoice: { Id: "QBO-INV-1" } });

    const res = await pushInvoiceToQbo("org1", "fin_cuid_123");

    expect(res.ok).toBe(true);
    expect(res.qboDocId).toBe("QBO-INV-1");

    // The invoice POST call: path carries the idempotency requestid.
    const invoiceCall = qboFetch.mock.calls.find(
      (c) => typeof c[1] === "string" && (c[1] as string).startsWith("/invoice")
    )!;
    expect(invoiceCall[1]).toBe("/invoice?requestid=fin_cuid_123");
    expect((invoiceCall[2] as { method?: string }).method).toBe("POST");

    // Payload includes the resolved ItemRef on the line.
    const body = JSON.parse((invoiceCall[2] as { body: string }).body);
    expect(body.Line[0].SalesItemLineDetail).toEqual({ ItemRef: { value: "ITEM-7" } });
    expect(body.Line[0].Amount).toBe(1000); // 100000 cents → $1000

    // Wrote qboDocId + Synced back, AND reset the P2-4 retry budget on success.
    expect(finUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          qboDocId: "QBO-INV-1",
          qboStatus: "Synced",
          qboAttempts: 0,
          qboNextAttemptAt: null,
        }),
      })
    );
    // A successful push does NOT touch the failure counter.
    expect(recordPushFailure).not.toHaveBeenCalled();
  });

  it("posts each approved accessorial as a separate SalesItem line", async () => {
    finFindFirst.mockResolvedValue(finRow({ invoiceAccessorialCents: 25_000 }));
    approvedInvoiceAccessorials.mockResolvedValue([{
      id: "acc-1",
      kind: "detention",
      description: "Accessorial — Detention",
      vehicle: "2024 Toyota Camry · VIN123",
      amountCents: 25_000,
    }]);
    getOrgConfig.mockResolvedValue("ITEM-7");
    qboFetch
      .mockResolvedValueOnce({ QueryResponse: { Customer: [{ Id: "CUST-1", DisplayName: "TMC Logistics" }] } })
      .mockResolvedValueOnce({ Invoice: { Id: "QBO-ACC" } });

    expect((await pushInvoiceToQbo("org1", "fin_cuid_123")).ok).toBe(true);
    const invoiceCall = qboFetch.mock.calls.find(
      (call) => typeof call[1] === "string" && (call[1] as string).startsWith("/invoice"),
    )!;
    const body = JSON.parse((invoiceCall[2] as { body: string }).body);
    expect(body.Line).toHaveLength(2);
    expect(body.Line[0].Amount).toBe(1000);
    expect(body.Line[1]).toMatchObject({
      Amount: 250,
      Description: "Accessorial — Detention · 2024 Toyota Camry · VIN123",
      SalesItemLineDetail: { ItemRef: { value: "ITEM-7" } },
    });
  });

  it("refuses a QBO push when the approved ledger does not crossfoot to its projection", async () => {
    finFindFirst.mockResolvedValue(finRow({ invoiceAccessorialCents: 25000 }));
    approvedInvoiceAccessorials.mockResolvedValue([{
      id: "acc-1",
      kind: "detention",
      description: "Accessorial — Detention",
      vehicle: null,
      amountCents: 20000,
    }]);

    const result = await pushInvoiceToQbo("org1", "fin_cuid_123");

    expect(result).toMatchObject({ ok: false });
    expect(qboFetch).not.toHaveBeenCalled();
    expect(captureError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("projection mismatch") }),
      expect.anything(),
    );
  });

  it("supports an accessorial-only invoice without emitting a zero-dollar haul line", async () => {
    finFindFirst.mockResolvedValue(finRow({ grossRate: 0, invoiceAccessorialCents: 25000 }));
    approvedInvoiceAccessorials.mockResolvedValue([{
      id: "acc-1",
      kind: "lumper",
      description: "Accessorial — Lumper",
      vehicle: null,
      amountCents: 25000,
    }]);
    getOrgConfig.mockResolvedValue("ITEM-7");
    qboFetch
      .mockResolvedValueOnce({ QueryResponse: { Customer: [{ Id: "CUST-1", DisplayName: "TMC Logistics" }] } })
      .mockResolvedValueOnce({ Invoice: { Id: "QBO-ACCESSORIAL-ONLY" } });

    expect((await pushInvoiceToQbo("org1", "fin_cuid_123")).ok).toBe(true);
    const invoiceCall = qboFetch.mock.calls.find(
      (call) => typeof call[1] === "string" && (call[1] as string).startsWith("/invoice"),
    )!;
    const body = JSON.parse((invoiceCall[2] as { body: string }).body);
    expect(body.Line).toEqual([
      expect.objectContaining({ Amount: 250, Description: "Accessorial — Lumper" }),
    ]);
  });

  it("looks up + caches the ItemRef when not already stored", async () => {
    finFindFirst.mockResolvedValue(finRow());
    getOrgConfig.mockResolvedValue(null); // not cached → must query QBO
    qboFetch
      .mockResolvedValueOnce({ QueryResponse: { Customer: [{ Id: "CUST-1", DisplayName: "TMC Logistics" }] } })
      .mockResolvedValueOnce({ QueryResponse: { Item: [{ Id: "ITEM-NEW", Name: "Freight" }] } })
      .mockResolvedValueOnce({ Invoice: { Id: "QBO-INV-2" } });

    const res = await pushInvoiceToQbo("org1", "fin_cuid_123");

    expect(res.ok).toBe(true);
    // Cached the found item, non-secret.
    expect(setOrgConfig).toHaveBeenCalledWith("org1", "qbo_item_ref", "ITEM-NEW", false);
    const invoiceCall = qboFetch.mock.calls.find(
      (c) => typeof c[1] === "string" && (c[1] as string).startsWith("/invoice")
    )!;
    const body = JSON.parse((invoiceCall[2] as { body: string }).body);
    expect(body.Line[0].SalesItemLineDetail.ItemRef.value).toBe("ITEM-NEW");
  });

  it("errors (no push) when the org has no QBO Service item to reference", async () => {
    finFindFirst.mockResolvedValue(finRow());
    getOrgConfig.mockResolvedValue(null);
    qboFetch
      .mockResolvedValueOnce({ QueryResponse: { Customer: [{ Id: "CUST-1", DisplayName: "TMC Logistics" }] } })
      .mockResolvedValueOnce({ QueryResponse: {} }); // no Item array → throw inside resolveItemRef

    const res = await pushInvoiceToQbo("org1", "fin_cuid_123");

    expect(res.ok).toBe(false);
    expect(res.skipped).toBeUndefined();
    // No invoice POST ever happened.
    expect(qboFetch.mock.calls.some((c) => String(c[1]).startsWith("/invoice"))).toBe(false);
    // Marked Error + captured. P2-4: the fault text is persisted to qboLastError.
    // F-B: the annotation is a GUARDED updateMany (qboDocId still null) so a
    // failing push can never overwrite a concurrent success's 'Synced'.
    const errCall = finUpdateMany.mock.calls.find(
      (c) => (c[0] as { data: Record<string, unknown> }).data.qboStatus === "Error"
    )!;
    expect((errCall[0] as { where: Record<string, unknown> }).where).toMatchObject({
      qboDocId: null,
    });
    const errData = (errCall[0] as { data: Record<string, string> }).data;
    expect(errData.qboStatus).toBe("Error");
    expect(typeof errData.qboLastError).toBe("string");
    expect(errData.qboLastError.length).toBeGreaterThan(0);
    expect(captureError).toHaveBeenCalled();
    // P2-4: the error path bumps the retry counter for THIS invoice row.
    expect(recordPushFailure).toHaveBeenCalledWith("org1", "invoice", "fin_cuid_123");
  });

  it("adopts an existing QBO invoice matching our DocNumber instead of creating (#F5 lost write-back)", async () => {
    // requestid's dedupe window at Intuit is minutes — a next-day retry of a row
    // whose qboDocId write-back was lost (crash after POST success) must find
    // and adopt the existing invoice, never create a second one.
    finFindFirst.mockResolvedValue(finRow({ invoiceNumber: "INV-0042" }));
    qboFetch.mockResolvedValueOnce({
      QueryResponse: { Invoice: [{ Id: "QBO-OLD", TotalAmt: 1000, Balance: 1000 }] },
    });

    const res = await pushInvoiceToQbo("org1", "fin_cuid_123");

    expect(res.ok).toBe(true);
    expect(res.skipped).toBe(true);
    expect(res.qboDocId).toBe("QBO-OLD");
    // Exactly one QBO call — the DocNumber query. NO create POST happened.
    expect(qboFetch).toHaveBeenCalledTimes(1);
    expect(decodeURIComponent(String(qboFetch.mock.calls[0][1]))).toContain(
      "DocNumber = 'INV-0042'"
    );
    expect(qboFetch.mock.calls.some((c) => String(c[1]).startsWith("/invoice"))).toBe(false);
    // Adopted Id written back as Synced + retry budget reset (P2-4).
    expect(finUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          qboDocId: "QBO-OLD",
          qboStatus: "Synced",
          qboAttempts: 0,
          qboNextAttemptAt: null,
        }),
      })
    );
  });

  it("proceeds to create when the DocNumber lookup finds nothing", async () => {
    finFindFirst.mockResolvedValue(finRow({ invoiceNumber: "INV-0043" }));
    getOrgConfig.mockResolvedValue("ITEM-7");
    qboFetch
      .mockResolvedValueOnce({ QueryResponse: {} }) // DocNumber lookup: no match
      .mockResolvedValueOnce({ QueryResponse: { Customer: [{ Id: "CUST-1", DisplayName: "TMC Logistics" }] } })
      .mockResolvedValueOnce({ Invoice: { Id: "QBO-INV-3" } });

    const res = await pushInvoiceToQbo("org1", "fin_cuid_123");

    expect(res.ok).toBe(true);
    expect(res.skipped).toBeUndefined();
    expect(res.qboDocId).toBe("QBO-INV-3");
    // Create POST carried the DocNumber + requestid.
    const invoiceCall = qboFetch.mock.calls.find(
      (c) => typeof c[1] === "string" && (c[1] as string).startsWith("/invoice")
    )!;
    expect(invoiceCall[1]).toBe("/invoice?requestid=fin_cuid_123");
    const body = JSON.parse((invoiceCall[2] as { body: string }).body);
    expect(body.DocNumber).toBe("INV-0043");
  });

  it("already-pushed (qboDocId set) returns skipped with NO network", async () => {
    finFindFirst.mockResolvedValue(finRow({ qboDocId: "QBO-EXISTING" }));

    const res = await pushInvoiceToQbo("org1", "fin_cuid_123");

    expect(res.ok).toBe(true);
    expect(res.skipped).toBe(true);
    expect(res.qboDocId).toBe("QBO-EXISTING");
    expect(qboFetch).not.toHaveBeenCalled();
    expect(finUpdate).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
describe("pushInvoiceToQbo — P2-2 driver Class tagging (fail-soft)", () => {
  it("adds ClassRef to the invoice line when the load has a driver and a Class resolves", async () => {
    finFindFirst.mockResolvedValue(finRow({ load: { ...finRow().load, driverId: "drv_9" } }));
    getOrgConfig.mockResolvedValue("ITEM-7");
    ensureDriverClass.mockResolvedValue("CLS-9"); // Class resolved for the driver
    qboFetch
      .mockResolvedValueOnce({ QueryResponse: { Customer: [{ Id: "C1", DisplayName: "TMC Logistics" }] } })
      .mockResolvedValueOnce({ Invoice: { Id: "QBO-CLS" } });

    const res = await pushInvoiceToQbo("org1", "fin_cuid_123");

    expect(res.ok).toBe(true);
    expect(ensureDriverClass).toHaveBeenCalledWith("org1", "drv_9");
    const invoiceCall = qboFetch.mock.calls.find(
      (c) => typeof c[1] === "string" && (c[1] as string).startsWith("/invoice")
    )!;
    const body = JSON.parse((invoiceCall[2] as { body: string }).body);
    expect(body.Line[0].SalesItemLineDetail.ClassRef).toEqual({ value: "CLS-9" });
    expect(body.Line[0].SalesItemLineDetail.ItemRef).toEqual({ value: "ITEM-7" });
  });

  it("adds NO ClassRef when the load has no driver (never calls ensureDriverClass)", async () => {
    finFindFirst.mockResolvedValue(finRow({ load: { ...finRow().load, driverId: null } }));
    getOrgConfig.mockResolvedValue("ITEM-7");
    qboFetch
      .mockResolvedValueOnce({ QueryResponse: { Customer: [{ Id: "C1", DisplayName: "TMC Logistics" }] } })
      .mockResolvedValueOnce({ Invoice: { Id: "QBO-NODRV" } });

    const res = await pushInvoiceToQbo("org1", "fin_cuid_123");

    expect(res.ok).toBe(true);
    expect(ensureDriverClass).not.toHaveBeenCalled();
    const invoiceCall = qboFetch.mock.calls.find(
      (c) => typeof c[1] === "string" && (c[1] as string).startsWith("/invoice")
    )!;
    const body = JSON.parse((invoiceCall[2] as { body: string }).body);
    expect("ClassRef" in body.Line[0].SalesItemLineDetail).toBe(false);
  });

  it("REGRESSION: a null (fail-soft) Class does NOT break the push — invoice still created, no ClassRef", async () => {
    finFindFirst.mockResolvedValue(finRow({ load: { ...finRow().load, driverId: "drv_9" } }));
    getOrgConfig.mockResolvedValue("ITEM-7");
    ensureDriverClass.mockResolvedValue(null); // non-Plus realm — fail-soft null
    qboFetch
      .mockResolvedValueOnce({ QueryResponse: { Customer: [{ Id: "C1", DisplayName: "TMC Logistics" }] } })
      .mockResolvedValueOnce({ Invoice: { Id: "QBO-SOFT" } });

    const res = await pushInvoiceToQbo("org1", "fin_cuid_123");

    expect(res.ok).toBe(true);
    expect(res.qboDocId).toBe("QBO-SOFT"); // push succeeded despite no Class
    const invoiceCall = qboFetch.mock.calls.find(
      (c) => typeof c[1] === "string" && (c[1] as string).startsWith("/invoice")
    )!;
    const body = JSON.parse((invoiceCall[2] as { body: string }).body);
    expect("ClassRef" in body.Line[0].SalesItemLineDetail).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe("pushInvoiceToQbo — P2-4 qboLastError dead-letter (regression)", () => {
  it("error path persists the fault text TRUNCATED to 500 chars", async () => {
    finFindFirst.mockResolvedValue(finRow());
    getOrgConfig.mockResolvedValue("ITEM-7");
    const longFault = "QBO API POST /invoice failed (400): " + "y".repeat(1000);
    qboFetch
      .mockResolvedValueOnce({ QueryResponse: { Customer: [{ Id: "C1", DisplayName: "TMC Logistics" }] } })
      .mockRejectedValueOnce(new Error(longFault)); // create throws

    const res = await pushInvoiceToQbo("org1", "fin_cuid_123");

    expect(res.ok).toBe(false);
    const errCall = finUpdateMany.mock.calls.find(
      (c) => (c[0] as { data: Record<string, unknown> }).data.qboStatus === "Error"
    )!;
    const data = (errCall[0] as { data: Record<string, string> }).data;
    expect(data.qboLastError.length).toBe(500);
    expect(data.qboLastError.startsWith("QBO API POST /invoice failed")).toBe(true);
  });

  it("success path CLEARS qboLastError (sets it null on the Synced write)", async () => {
    finFindFirst.mockResolvedValue(finRow());
    getOrgConfig.mockResolvedValue("ITEM-7");
    qboFetch
      .mockResolvedValueOnce({ QueryResponse: { Customer: [{ Id: "C1", DisplayName: "TMC Logistics" }] } })
      .mockResolvedValueOnce({ Invoice: { Id: "QBO-CLR" } });

    const res = await pushInvoiceToQbo("org1", "fin_cuid_123");

    expect(res.ok).toBe(true);
    expect(finUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ qboStatus: "Synced", qboLastError: null }),
      })
    );
  });
});

// ---------------------------------------------------------------------------
describe("pushInvoiceToQbo — COD refusal (owner rule, adversarial FIX B)", () => {
  // OWNER RULE (locked): a COD load is never invoiced (cash collected at delivery)
  // so it is never pushed to QBO as a receivable. Defense in depth behind the sync
  // cron's WHERE exclusion + the loads route's cross-field status guard — this
  // covers the manual retry endpoint and any future caller. Crucially the skip
  // burns NOTHING: no qboAttempts increment, no qboStatus annotation, no
  // dead-letter noise — unlike the $0 guard, there is no DB write at all.
  const codLoad = {
    customerName: "TMC Logistics",
    origin: "Dallas",
    destination: "Chicago",
    loadNumber: "L-42",
    paymentMethod: "COD",
  };

  it("refuses a COD load with a clean skip — NO QBO call, NO attempt burn, NO DB write", async () => {
    finFindFirst.mockResolvedValue(finRow({ load: codLoad }));

    const res = await pushInvoiceToQbo("org1", "fin_cuid_123");

    expect(res.ok).toBe(false);
    expect(res.skipped).toBe(true);
    expect(res.message).toMatch(/COD load/);
    expect(res.message).toMatch(/never pushed to QBO/);
    expect(qboFetch).not.toHaveBeenCalled();          // no network
    expect(finUpdate).not.toHaveBeenCalled();         // no annotation (unlike $0 guard)
    expect(recordPushFailure).not.toHaveBeenCalled(); // no qboAttempts burn
  });

  it("an explicit BILL load proceeds to push (the refusal doesn't over-reach)", async () => {
    finFindFirst.mockResolvedValue(finRow({ load: { ...codLoad, paymentMethod: "BILL" } }));
    getOrgConfig.mockResolvedValue("ITEM-7"); // ItemRef cached
    qboFetch
      .mockResolvedValueOnce({ QueryResponse: { Customer: [{ Id: "CUST-1", DisplayName: "TMC Logistics" }] } })
      .mockResolvedValueOnce({ Invoice: { Id: "QBO-INV-9" } });

    const res = await pushInvoiceToQbo("org1", "fin_cuid_123");

    expect(res.ok).toBe(true);
    expect(res.qboDocId).toBe("QBO-INV-9");
  });

  it("an already-pushed COD row still reports the idempotent 'already pushed' (guard sits AFTER the qboDocId check)", async () => {
    // A hypothetical legacy COD row that DID reach QBO before the rule: the
    // truthful answer is "already pushed" (nothing new is created either way).
    finFindFirst.mockResolvedValue(finRow({ qboDocId: "QBO-OLD-1", load: codLoad }));
    const res = await pushInvoiceToQbo("org1", "fin_cuid_123");
    expect(res.ok).toBe(true);
    expect(res.skipped).toBe(true);
    expect(res.qboDocId).toBe("QBO-OLD-1");
  });
});
