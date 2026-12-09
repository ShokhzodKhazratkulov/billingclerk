import { beforeEach, describe, expect, it, vi } from "vitest";

const session = { orgId: "org1", role: "admin", email: "admin@tenant.com", userId: "u1" };
type AuditChanges = {
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
};
const auditWriter = vi.hoisted(() =>
  vi.fn<(
    actor: unknown,
    input: { changes?: AuditChanges },
    tx: unknown
  ) => Promise<void>>(async () => {})
);

vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/require-auth", () => ({ requireOrgSession: vi.fn(async () => session) }));
vi.mock("@/lib/audit", () => ({ logAction: auditWriter }));
vi.mock("@/lib/audit-critical", () => ({ logActionCritical: auditWriter }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));
vi.mock("@/lib/customer", () => ({ resolveCustomerId: vi.fn(async () => null) }));
vi.mock("@/lib/p6/legacy-sync", () => import("@/test/p6-legacy-sync-mock"));
vi.mock("@/lib/loads/update-completion", () => ({
  scheduleLoadUpdateCompletion: vi.fn(),
}));

type Fin = {
  id: string;
  grossRate: number;
  driverPay: number;
  netProfit: number;
  invoiceStatus: string;
  paidAmountCents: number | null;
  writeOffCents: number | null;
  paidDate: Date | null;
  paymentReference: string | null;
  invoiceNumber: string | null;
  sentAt: Date | null;
  invoicedAt: Date | null;
  dueDate: Date | null;
};

function txReflecting(fin: Fin, driverId: string | null = null) {
  const current = {
    id: "load1",
    orgId: "org1",
    driverId,
    status: "Delivered",
    paymentMethod: "BILL",
    paymentTerms: "Net 30",
    origin: null,
    destination: null,
    originAddress: null,
    destinationAddress: null,
    deliveryDate: new Date("2026-07-01T00:00:00Z"),
    promisedDeliveryDate: null,
    pickupDate: null,
    settledOnSettlementId: null,
    driverWorkflow: null,
    orderId: null,
    order: null,
    financials: fin,
  };
  const update = vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
    const written = (data.financials as {
      upsert?: { update?: Record<string, unknown> };
    } | undefined)?.upsert?.update ?? {};
    return { ...current, ...data, financials: { ...fin, ...written } };
  });
  return {
    $queryRaw: vi.fn(async () => [{ id: "load1" }]),
    $executeRaw: vi.fn(async () => 1),
    load: { findFirst: vi.fn(async () => current), update },
    tripLoad: { findFirst: vi.fn(async () => null), count: vi.fn(async () => 0) },
    settlementLine: { count: vi.fn(async () => 0) },
    driver: { findFirst: vi.fn(async () => null) },
    financials: {
      findFirst: vi.fn(async () => ({
        ...fin,
        loadId: "load1",
        qboDocId: null,
        load: { status: "Delivered", customerId: null, paymentMethod: "BILL" },
      })),
    },
    invoicePayment: { count: vi.fn(async () => 0) },
    document: { updateMany: vi.fn(async () => ({ count: 0 })) },
  };
}

let currentTx: ReturnType<typeof txReflecting>;
vi.mock("@/lib/with-org", () => ({
  withOrg: vi.fn(async (_orgId: string, run: (tx: unknown) => unknown) => run(currentTx)),
}));

import { NextRequest } from "next/server";
import { PUT } from "./route";

const finBase: Fin = {
  id: "fin1",
  grossRate: 200000,
  driverPay: 0,
  netProfit: 200000,
  invoiceStatus: "Invoiced",
  paidAmountCents: null,
  writeOffCents: null,
  paidDate: null,
  paymentReference: null,
  invoiceNumber: null,
  sentAt: null,
  invoicedAt: null,
  dueDate: null,
};

function put(body: unknown) {
  return new NextRequest("http://x/api/loads", {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

function loggedChanges() {
  return auditWriter.mock.calls.at(-1)?.[1].changes;
}

beforeEach(() => vi.clearAllMocks());

describe("PUT /api/loads — complete before/after audit", () => {
  it("records before/after gross + derived net profit", async () => {
    currentTx = txReflecting({ ...finBase });
    expect((await PUT(put({ id: "load1", financials: { grossRate: "500.00" } }))).status)
      .toBe(200);
    expect(loggedChanges()?.before).toMatchObject({ grossRate: 200000 });
    expect(loggedChanges()?.after).toMatchObject({ grossRate: 50000, netProfit: 50000 });
    expect(loggedChanges()?.after).not.toHaveProperty("driverId");
  });

  it("folds status into a simultaneous money audit", async () => {
    currentTx = txReflecting({ ...finBase });
    expect((await PUT(put({
      id: "load1",
      status: "Cancelled",
      financials: { grossRate: "10.00" },
    }))).status).toBe(200);
    expect(loggedChanges()?.before).toMatchObject({ status: "Delivered", grossRate: 200000 });
    expect(loggedChanges()?.after).toMatchObject({ status: "Cancelled", grossRate: 1000 });
  });

  it("records a status-only update", async () => {
    currentTx = txReflecting({ ...finBase });
    expect((await PUT(put({ id: "load1", status: "Cancelled" }))).status).toBe(200);
    expect(loggedChanges()).toEqual({
      before: { status: "Delivered" },
      after: { status: "Cancelled" },
    });
  });

  it("records non-money operator fields", async () => {
    currentTx = txReflecting({ ...finBase });
    expect((await PUT(put({ id: "load1", origin: "Dallas" }))).status).toBe(200);
    expect(loggedChanges()).toEqual({
      before: { origin: null },
      after: { origin: "Dallas" },
    });
  });
});
