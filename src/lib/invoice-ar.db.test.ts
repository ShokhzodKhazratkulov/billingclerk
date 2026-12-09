/** Disposable-only proof of invoice ownership, ledger reductions and cancellation. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { NextRequest } from "next/server";
import type { OrgSession } from "./require-auth";

const state = vi.hoisted(() => ({ failAudit: false, actor: null as OrgSession | null, closeApp: undefined as (() => Promise<void>) | undefined }));
vi.mock("./audit-critical", async importOriginal => {
  const actual = await importOriginal<typeof import("./audit-critical")>();
  return { ...actual, logActionCritical: (...args: Parameters<typeof actual.logActionCritical>) => {
    if (state.failAudit) throw new Error("Synthetic critical-audit failure");
    return actual.logActionCritical(...args);
  } };
});
vi.mock("./require-auth", () => ({ requireOrgSession: async () => state.actor }));
vi.mock("./loads/update-completion", () => ({ scheduleLoadUpdateCompletion: vi.fn() }));
vi.mock("./qbo/client", () => ({ isQboConfigured: () => false }));
vi.mock("./qbo/invoice-sync", () => ({ pushInvoiceToQbo: vi.fn() }));
vi.mock("./invoice-email", () => ({ sendInvoiceEmail: vi.fn(async () => undefined) }));
vi.mock("./db", async importOriginal => {
  const url = process.env.RLS_APP_DATABASE_URL;
  if (!url) return importOriginal();
  const [{ PrismaClient }, { PrismaPg }, { default: postgres }] = await Promise.all([
    import("@prisma/client"), import("@prisma/adapter-pg"), import("pg"),
  ]);
  const pool = new postgres.Pool({ connectionString: url, max: 6 });
  state.closeApp = () => pool.end();
  return { default: new PrismaClient({ adapter: new PrismaPg(pool) }) };
});
import prisma from "./db";
import { withOrg } from "./with-org";
import { splitOrderTx } from "./p6/split-order";
import { createLoadAccessorial, mutateLoadAccessorial } from "./revenue/accessorials";
import { createInvoice } from "./invoice";
import { arAging, outstandingAR, dashboardDrillAmount, resolveDrill } from "./dashboard-metrics";
import { arExportRow } from "./ar-worklist";
import { unpaidTotalCents } from "./billing-view-helpers";
import { customerARRollup } from "./customer";
import { readMcpCashInputs } from "./mcp/cash-position-read";
import type { McpReadContext } from "./mcp/read-context";
import { mcpCashMetricLoads, shapeMcpCashPosition } from "./mcp/cash-position";
import { captureAndPersistArSnapshot } from "./ar-snapshot";
import type { Load } from "./hooks/load-types";
import { POST as postPayment } from "@/app/api/payments/route";
import { POST as reversePayment } from "@/app/api/payments/void/route";
import { POST as voidInvoice } from "@/app/api/invoices/void/route";
import { PUT as updateLoad } from "@/app/api/loads/route";

const ownerUrl = process.env.TEST_DATABASE_URL;
const appUrl = process.env.RLS_APP_DATABASE_URL;
const run = `ar_acceptance_${randomUUID().replaceAll("-", "")}`;
const actor = { orgId: run, userId: `${run}_user`, email: `${run}@example.test`, role: "owner" };
const asOf = new Date("2026-10-01T12:00:00Z");
const request = (path: string, body: unknown, method = "POST") => new NextRequest(`http://localhost:3000${path}`, {
  method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

describe.skipIf(!ownerUrl || !appUrl)("invoice/ledger AR on PostgreSQL 18", () => {
  let ownerPool: pg.Pool;
  let owner: PrismaClient;
  beforeAll(async () => {
    const address = new URL(ownerUrl!);
    expect(["localhost", "127.0.0.1"]).toContain(address.hostname);
    expect(new URL(appUrl!).host).toBe(address.host);
    expect(new URL(appUrl!).pathname).toBe(address.pathname);
    ownerPool = new pg.Pool({ connectionString: ownerUrl });
    owner = new PrismaClient({ adapter: new PrismaPg(ownerPool) });
    const roles = await prisma.$queryRaw<Array<{ bypass: boolean; superuser: boolean }>>`
      SELECT rolbypassrls AS bypass, rolsuper AS superuser FROM pg_roles WHERE rolname = current_user
    `;
    expect(roles).toEqual([{ bypass: false, superuser: false }]);
    await owner.organization.create({ data: { id: run, name: "Synthetic AR acceptance" } });
    await owner.user.create({ data: { id: actor.userId, email: actor.email, name: "Synthetic owner" } });
    await owner.userOrganization.create({ data: { userId: actor.userId, orgId: run, role: "owner", status: "active" } });
    state.actor = actor;
  });
  afterAll(async () => {
    // Preserve synthetic rows; complete gates always receive a fresh database.
    await owner?.$disconnect();
    await ownerPool?.end();
    await prisma.$disconnect();
    await state.closeApp?.();
  });

  it("reconciles split invoices, receipt/credit/write-off postings, cancellation, repeats and concurrent bounds", async () => {
    const seed = await withOrg(run, async tx => {
      const customer = await tx.customer.create({ data: { orgId: run, name: "Synthetic AR broker" } });
      const a = await tx.driver.create({ data: { orgId: run, name: "Synthetic A" } });
      const b = await tx.driver.create({ data: { orgId: run, name: "Synthetic B" } });
      const load = await tx.load.create({ data: {
        orgId: run, customerId: customer.id, customerName: customer.name,
        origin: "Synthetic origin", destination: "Synthetic destination", status: "Pending",
        driverId: a.id, vehicleCount: 2, vehicleInfo: "Synthetic vehicle", paymentMethod: "BILL",
        financials: { create: { orgId: run, grossRate: 100_000, driverPay: 50_000, netProfit: 50_000 } },
      }, include: { financials: true } });
      const current = await tx.load.findUniqueOrThrow({ where: { id: load.id }, include: { order: true } });
      const vehicles = await tx.vehicle.findMany({ where: { orgId: run, assignedLoadId: load.id }, orderBy: { position: "asc" } });
      const split = await splitOrderTx(tx, actor, {
        orderId: current.orderId!, sourceLoadId: load.id, selectedVehicleIds: [vehicles[1].id],
        newDriverId: b.id, expectedOrderUpdatedAt: current.order!.updatedAt,
        sourceAllocation: { allocatedGrossCents: 60_000, driverPayCents: 30_000 },
        newAllocation: { allocatedGrossCents: 40_000, driverPayCents: 20_000 }, route: "test-invoice-ar",
      });
      expect(split.ok).toBe(true);
      if (!split.ok) throw new Error(split.reason);
      return { loadId: load.id, siblingId: split.newLoadId, financialsId: load.financials!.id, orderId: current.orderId! };
    });
    await withOrg(run, async tx => {
      const fee = await createLoadAccessorial(tx, run, seed.siblingId, { kind: "detention", amount: "50.00", billable: true });
      await mutateLoadAccessorial(tx, run, seed.siblingId, "owner", { accessorialId: fee.id, action: "approve", approvalReference: "SYNTHETIC" });
      await tx.load.updateMany({ where: { orgId: run, orderId: seed.orderId }, data: { status: "Delivered", deliveryDate: new Date("2026-07-01T12:00:00Z") } });
    });
    expect(await createInvoice(seed.siblingId, run, actor)).toMatchObject({ ok: true, loadId: seed.loadId });
    async function balances(expected: number) {
      await withOrg(run, async tx => {
        const loads = await tx.load.findMany({ where: { orgId: run }, include: { financials: true, compensation: true } });
        const inputs = await readMcpCashInputs({ orgId: run, db: tx } as unknown as McpReadContext);
        expect(outstandingAR(loads)).toBe(expected);
        expect(arAging(loads, asOf.getTime()).total).toBe(expected);
        expect(arAging(mcpCashMetricLoads(inputs.loads), asOf.getTime()).total).toBe(expected);
        expect(shapeMcpCashPosition(inputs, asOf).receivables.outstandingCents).toBe(expected);
        expect(resolveDrill(loads, { kind: "outstandingAR" }).reduce((sum, load) => sum + dashboardDrillAmount(load, "openBalance"), 0)).toBe(expected);
        const wireLoads = JSON.parse(JSON.stringify(loads)) as Load[];
        expect(unpaidTotalCents(wireLoads)).toBe(expected);
        expect(arExportRow(wireLoads.find(l => l.id === seed.loadId)!, asOf.getTime())[12]).toBe((expected / 100).toFixed(2));
        const [customer] = await customerARRollup(run, tx);
        expect(customer.owedCents).toBe(expected);
      });
    }
    await balances(105_000);
    const post = (amount: string, direction = "receipt", overrides: Record<string, unknown> = {}) => postPayment(request("/api/payments", {
      financialsId: seed.financialsId, requestId: randomUUID(), amount, direction,
      method: "ach", receivedDate: "2026-09-01", shortPayNotes: direction === "receipt" ? null : "Approved synthetic adjustment",
      shortPayReasonCode: direction === "shortpay" ? "rate-dispute" : null, ...overrides,
    }));
    const requestId = randomUUID();
    expect((await post("250.00", "receipt", { requestId })).status).toBe(201);
    expect((await post("250.00", "receipt", { requestId })).status).toBe(200);
    expect((await post("251.00", "receipt", { requestId })).status).toBe(409);
    expect((await post("100.00", "adjustment")).status).toBe(201);
    expect((await post("50.00", "shortpay")).status).toBe(201);
    await balances(65_000);
    await captureAndPersistArSnapshot(run, asOf);
    for (const id of [seed.loadId, seed.siblingId]) {
      expect((await updateLoad(request("/api/loads", { id, status: "Cancelled" }, "PUT"))).status).toBe(200);
      await balances(65_000);
    }
    state.actor = { ...actor, role: "dispatcher" };
    expect((await post("1.00", "adjustment")).status).toBe(403);
    state.actor = { ...actor, orgId: `${run}_other` };
    expect((await post("1.00", "adjustment")).status).toBe(404);
    state.actor = actor;
    expect((await post("650.01", "adjustment")).status).toBe(409);
    expect((await post("1.00", "adjustment", { shortPayNotes: "" })).status).toBe(400);
    const concurrent = await Promise.all([post("400.00", "shortpay"), post("400.00", "shortpay")]);
    expect(concurrent.map(r => r.status).sort()).toEqual([201, 409]);
    await balances(25_000);
    expect(await captureAndPersistArSnapshot(run, asOf)).toBeNull();
    const snapshot = await withOrg(run, tx => tx.arSnapshot.findFirst({ where: { orgId: run } }));
    expect(snapshot?.totalCents).toBe(65_000);
    const auditCount = await withOrg(run, tx => tx.auditLog.count({ where: { orgId: run, action: "payment.post" } }));
    expect(auditCount).toBe(4);
    const finalCredit = await post("250.00", "adjustment");
    expect(finalCredit.status).toBe(201);
    const posted = await finalCredit.json();
    await balances(0);
    expect((await reversePayment(request("/api/payments/void", { financialsId: seed.financialsId,
      paymentId: posted.payment.id, reason: "Synthetic credit reversal" }))).status).toBe(201);
    await balances(25_000);
    const cash = await withOrg(run, tx => tx.invoicePayment.findMany({ where: { orgId: run,
      financialsId: seed.financialsId, direction: "receipt" } }));
    expect(cash).toHaveLength(1);
    expect(cash[0]).toMatchObject({ amountCents: 25_000, voidedAt: null });
  });
  it("voids an imported unpaid invoice with no issue date, preserves history and seals retries", async () => {
    state.actor = actor;
    const load = await withOrg(run, tx => tx.load.create({ data: {
      orgId: run, origin: "Synthetic A", destination: "Synthetic B", customerName: "Synthetic void",
      status: "Cancelled", paymentMethod: "BILL",
      financials: { create: { orgId: run, grossRate: 50000, driverPay: 0, netProfit: 50000,
        invoiceStatus: "Sent", invoiceNumber: `VOID-${randomUUID()}`, invoicedAt: null } },
    }, include: { financials: true } }));
    const body = { loadId: load.id, reason: "Synthetic invoice correction", expectedInvoiceNumber: load.financials!.invoiceNumber };
    state.actor = { ...actor, role: "dispatcher" };
    expect((await voidInvoice(request("/api/invoices/void", body))).status).toBe(403);
    state.actor = actor;
    expect((await voidInvoice(request("/api/invoices/void", { ...body, reason: " " }))).status).toBe(400);
    expect((await voidInvoice(request("/api/invoices/void", { ...body, expectedInvoiceNumber: "stale" }))).status).toBe(409);
    expect((await updateLoad(request("/api/loads", { id: load.id, financials: { invoiceStatus: "Pending" } }, "PUT"))).status).toBe(409);
    // Imported issued rows can have no number: old routes must not bypass the
    // explicit action by clearing only their status after activation.
    await expect(withOrg(run, async tx => {
      await tx.$executeRawUnsafe("SET LOCAL app.acc1_canonical_write = 'on'");
      await tx.financials.update({ where: { id: load.financials!.id }, data: { invoiceStatus: "Pending" } });
    })).rejects.toThrow("explicit invoice void action");
    const results = await Promise.all([voidInvoice(request("/api/invoices/void", body)), voidInvoice(request("/api/invoices/void", body))]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    expect((await voidInvoice(request("/api/invoices/void", body))).status).toBe(409);
    await withOrg(run, async tx => {
      const current = await tx.load.findUniqueOrThrow({ where: { id: load.id }, include: { financials: true } });
      expect(current.financials).toMatchObject({ grossRate: 50000, invoiceStatus: "Pending", invoiceNumber: null, invoicedAt: null });
      expect(current.financials!.invoiceVoidedAt).toBeInstanceOf(Date);
      expect(outstandingAR([current])).toBe(0);
      const audits = await tx.auditLog.findMany({ where: { orgId: run, action: "invoice.void", entityId: load.id } });
      expect(audits).toHaveLength(1);
      expect(JSON.parse(audits[0].changes!)).toMatchObject({ before: { grossRate: 50000, invoiceNumber: body.expectedInvoiceNumber, invoicedAt: null } });
      expect(await tx.invoicePayment.count({ where: { orgId: run, financialsId: load.financials!.id } })).toBe(0);
    });
    const refused = await postPayment(request("/api/payments", { financialsId: load.financials!.id,
      requestId: randomUUID(), amount: "1.00", direction: "receipt", method: "ach", receivedDate: "2026-09-01" }));
    expect(refused.status).toBe(409);
    expect((await updateLoad(request("/api/loads", { id: load.id, financials: { invoiceStatus: "Sent" } }, "PUT"))).status).toBe(409);
    // Exact older writer shapes cannot reopen or post cash to the explicit seal.
    await expect(withOrg(run, async tx => {
      await tx.$executeRawUnsafe("SET LOCAL app.acc1_canonical_write = 'on'");
      await tx.financials.update({ where: { id: load.financials!.id }, data: { invoiceStatus: "Invoiced", invoiceNumber: "OLD-REISSUE" } });
    })).rejects.toThrow("old writer");
    await expect(withOrg(run, tx => tx.invoicePayment.create({ data: { orgId: run,
      financialsId: load.financials!.id, requestId: randomUUID(), amountCents: 100,
      direction: "receipt", method: "ach", receivedDate: asOf, actorKind: "system" } }))).rejects.toThrow("voided invoice");
    await withOrg(run, async tx => {
      const customer = await tx.customer.create({ data: { orgId: run, name: "Synthetic reissue" } });
      await tx.load.update({ where: { id: load.id }, data: { status: "Delivered", customerId: customer.id } });
    });
    state.failAudit = true;
    try { await expect(createInvoice(load.id, run, actor)).rejects.toThrow("Synthetic critical-audit failure"); }
    finally { state.failAudit = false; }
    const stillVoided = await withOrg(run, tx => tx.financials.findUniqueOrThrow({ where: { id: load.financials!.id } }));
    expect(stillVoided.invoiceVoidedAt).toBeInstanceOf(Date);
    expect(stillVoided.invoiceNumber).toBeNull();
    const reissue = await createInvoice(load.id, run, actor);
    expect(reissue, JSON.stringify(reissue)).toMatchObject({ ok: true, created: true });
    expect(reissue.invoiceNumber).not.toBe(body.expectedInvoiceNumber);
    const reissued = await withOrg(run, tx => tx.financials.findUniqueOrThrow({ where: { id: load.financials!.id } }));
    expect(reissued.invoiceVoidedAt).toBeNull();
    await expect(owner.$transaction(async tx => {
      await tx.$executeRawUnsafe("SET LOCAL app.invoice_void_activate = 'on'");
      await tx.appConfig.update({ where: { key: "invoice-void:compatible-writes" }, data: { value: "disabled" } });
    })).rejects.toThrow("forward-only");
  });

  it("rolls back voids and credits when durable audit cannot be written", async () => {
    state.actor = actor;
    const load = await withOrg(run, tx => tx.load.create({ data: { orgId: run,
      origin: "A", destination: "B", customerName: "Synthetic audit", status: "Delivered", paymentMethod: "BILL",
      financials: { create: { orgId: run, grossRate: 10000, driverPay: 0, netProfit: 10000,
        invoiceStatus: "Sent", invoiceNumber: `AUDIT-${randomUUID()}` } },
    }, include: { financials: true } }));
    state.failAudit = true;
    try {
      expect((await voidInvoice(request("/api/invoices/void", { loadId: load.id,
        expectedInvoiceNumber: load.financials!.invoiceNumber, reason: "Synthetic void" }))).status).toBe(500);
      expect((await postPayment(request("/api/payments", { financialsId: load.financials!.id,
        requestId: randomUUID(), amount: "100.00", direction: "adjustment", method: "offset",
        receivedDate: "2026-09-30", shortPayNotes: "Synthetic credit" }))).status).toBe(500);
    } finally { state.failAudit = false; }
    const fin = await withOrg(run, tx => tx.financials.findUniqueOrThrow({ where: { id: load.financials!.id }, include: { payments: true } }));
    expect(fin).toMatchObject({ invoiceStatus: "Sent", invoiceNumber: load.financials!.invoiceNumber,
      invoiceVoidedAt: null, paidAmountCents: null, writeOffCents: null, payments: [] });
  });

});
