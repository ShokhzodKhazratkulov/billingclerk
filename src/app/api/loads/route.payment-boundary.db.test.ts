import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import pg from "pg";
import prisma from "@/lib/db";
import { postPayment } from "@/lib/payments/post-payment";

const actor = vi.hoisted(() => ({
  orgId: "",
  userId: "",
  email: "",
  role: "admin",
}));

vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => actor) }));
vi.mock("@/lib/require-auth", () => ({ requireOrgSession: vi.fn(async () => actor) }));
vi.mock("@/lib/loads/update-completion", () => ({
  scheduleLoadUpdateCompletion: vi.fn(),
}));
vi.mock("@/lib/geocode-load-schedule", () => ({ scheduleLoadLaneResolution: vi.fn() }));
vi.mock("@/lib/mileage/resolve", () => ({ scheduleLoadMilesBackfill: vi.fn() }));

import { POST, PUT } from "./route";
import { post, put } from "./route-fixtures";

const DB_URL = process.env.TEST_DATABASE_URL;
const RUN = `acc1_route_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;
const loadId = `${RUN}_load`;
const financialsId = `${RUN}_fin`;

describe.skipIf(!DB_URL)("load route — real PostgreSQL payment boundaries", () => {
  let observer: pg.Pool;

  beforeAll(async () => {
    actor.orgId = `${RUN}_org`;
    actor.userId = `${RUN}_user`;
    actor.email = `${RUN}@example.test`;
    observer = new pg.Pool({
      connectionString: DB_URL,
      max: 3,
      application_name: "acc1_route_boundary_observer",
    });
    await prisma.organization.create({
      data: { id: actor.orgId, name: `ACC-1 route boundary ${RUN}` },
    });
    await prisma.user.create({
      data: { id: actor.userId, email: actor.email, name: "ACC-1 route tester" },
    });
    await prisma.userOrganization.create({
      data: {
        id: `${RUN}_member`,
        orgId: actor.orgId,
        userId: actor.userId,
        role: "admin",
        status: "active",
      },
    });
    await prisma.load.create({
      data: {
        id: loadId,
        orgId: actor.orgId,
        status: "Delivered",
        paymentMethod: "BILL",
        paymentTerms: "Net 30",
        origin: "Dallas TX",
        destination: "Miami FL",
        customerName: "ACC-1 route broker",
        loadNumber: `${RUN}-1`,
        financials: {
          create: {
            id: financialsId,
            orgId: actor.orgId,
            grossRate: 100_000,
            driverPay: 70_000,
            netProfit: 30_000,
            invoiceStatus: "Sent",
            invoiceNumber: `INV-${RUN}`,
            invoicedAt: new Date("2026-08-01T00:00:00.000Z"),
          },
        },
      },
    });
  });

  afterAll(async () => {
    await observer?.end();
  });

  beforeEach(() => {
    actor.role = "admin";
  });

  async function seedInvoice(suffix: string, grossRate = 100_000) {
    const seededLoadId = `${RUN}_${suffix}_load`;
    const seededFinancialsId = `${RUN}_${suffix}_fin`;
    await prisma.load.create({
      data: {
        id: seededLoadId,
        orgId: actor.orgId,
        status: "Delivered",
        paymentMethod: "BILL",
        paymentTerms: "Net 30",
        origin: "Dallas TX",
        destination: "Miami FL",
        customerName: `ACC-1 ${suffix} broker`,
        loadNumber: `${RUN}-${suffix}`,
        financials: {
          create: {
            id: seededFinancialsId,
            orgId: actor.orgId,
            grossRate,
            driverPay: 0,
            netProfit: grossRate,
            invoiceStatus: "Sent",
            invoiceNumber: `INV-${RUN}-${suffix}`,
            invoicedAt: new Date("2026-08-01T00:00:00.000Z"),
          },
        },
      },
    });
    return { loadId: seededLoadId, financialsId: seededFinancialsId };
  }

  function book(financials: string, amountCents: number, suffix: string) {
    return prisma.$transaction((tx) => postPayment(tx, actor.orgId, {
      requestId: `${RUN}:${suffix}:payment`,
      financialsId: financials,
      amountCents,
      direction: "receipt",
      method: "ach",
      referenceNumber: `${RUN}-${suffix}`,
      receivedDate: new Date("2026-09-01T12:00:00.000Z"),
      actorKind: "user",
      postedByUserId: actor.userId,
      postedByEmail: actor.email,
    }));
  }

  async function waitUntilBlockedBy(blockerPid: number, timeoutMs = 5_000) {
    const started = Date.now();
    for (;;) {
      const result = await observer.query<{ waiting: number }>(
        `SELECT count(*)::int AS waiting
           FROM pg_stat_activity a
          WHERE $1 = ANY(pg_blocking_pids(a.pid))`,
        [blockerPid],
      );
      if ((result.rows[0]?.waiting ?? 0) > 0) return;
      if (Date.now() - started > timeoutMs) {
        throw new Error("expected the real load route to wait behind the settlement writer");
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  it("serializes a due-date PUT behind a settlement winner without overwriting its money", async () => {
    const winner = await observer.connect();
    try {
      await winner.query("BEGIN");
      const pid = await winner.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      await winner.query(
        `UPDATE "Financials"
            SET "grossRate"=120000,"driverPay"=84000,"netProfit"=36000
          WHERE id=$1 AND "orgId"=$2`,
        [financialsId, actor.orgId],
      );

      const route = PUT(put({ id: loadId, financials: { dueDate: "2026-10-01" } }));
      await waitUntilBlockedBy(pid.rows[0].pid);
      await winner.query("COMMIT");

      const response = await route;
      expect(response.status).toBe(200);
      await expect(prisma.financials.findUniqueOrThrow({
        where: { id: financialsId },
        select: { grossRate: true, driverPay: true, netProfit: true, dueDate: true },
      })).resolves.toEqual({
        grossRate: 120_000,
        driverPay: 84_000,
        netProfit: 36_000,
        dueDate: new Date("2026-10-01T00:00:00.000Z"),
      });
    } finally {
      await winner.query("ROLLBACK").catch(() => undefined);
      winner.release();
    }
  });

  it.each([
    { label: "with a reference", suffix: "referenced", paymentReference: `${RUN}-first-reference` },
    { label: "without a reference", suffix: "unreferenced", paymentReference: undefined },
  ])("creates the first Financials row and posts payment after activation $label", async ({
    suffix,
    paymentReference,
  }) => {
    const unpricedLoadId = `${RUN}_first_payment_${suffix}_load`;
    await prisma.load.create({
      data: {
        id: unpricedLoadId,
        orgId: actor.orgId,
        status: "Delivered",
        paymentMethod: "BILL",
        paymentTerms: "Net 30",
        origin: "Phoenix AZ",
        destination: "Las Vegas NV",
        customerName: `ACC-1 first payment ${suffix} broker ${RUN}`,
        loadNumber: `${RUN}-first-payment-${suffix}`,
      },
    });

    const response = await PUT(put({
      id: unpricedLoadId,
      financials: {
        invoiceStatus: "Paid",
        grossRate: 1_000,
        paidAmountCents: 1_000,
        ...(paymentReference ? { paymentReference } : {}),
      },
    }));

    expect(response.status).toBe(200);
    const financials = await prisma.financials.findUniqueOrThrow({
      where: { loadId: unpricedLoadId },
      select: {
        id: true,
        invoiceStatus: true,
        grossRate: true,
        paidAmountCents: true,
        paymentReference: true,
      },
    });
    expect(financials).toMatchObject({
      invoiceStatus: "Paid",
      grossRate: 100_000,
      paidAmountCents: 100_000,
      paymentReference: paymentReference ?? null,
    });
    await expect(prisma.invoicePayment.count({
      where: { orgId: actor.orgId, financialsId: financials.id },
    })).resolves.toBe(1);
  });

  it("403s dispatcher reprices that would indirectly close or reopen payment state", async () => {
    const closing = await seedInvoice("dispatcher-close");
    const reopening = await seedInvoice("dispatcher-reopen");
    await book(closing.financialsId, 80_000, "close");
    await book(reopening.financialsId, 100_000, "reopen");
    const beforeCounts = await Promise.all([
      prisma.invoicePayment.count({ where: { orgId: actor.orgId, financialsId: closing.financialsId } }),
      prisma.invoicePayment.count({ where: { orgId: actor.orgId, financialsId: reopening.financialsId } }),
    ]);
    actor.role = "dispatcher";

    const [closeResponse, reopenResponse] = await Promise.all([
      PUT(put({ id: closing.loadId, financials: { grossRate: 800 } })),
      PUT(put({ id: reopening.loadId, financials: { grossRate: 1200 } })),
    ]);

    expect(closeResponse.status).toBe(403);
    expect(reopenResponse.status).toBe(403);
    await expect(prisma.financials.findMany({
      where: { id: { in: [closing.financialsId, reopening.financialsId] } },
      orderBy: { id: "asc" },
      select: { id: true, grossRate: true, invoiceStatus: true, paidAmountCents: true },
    })).resolves.toEqual([
      { id: closing.financialsId, grossRate: 100_000, invoiceStatus: "Sent", paidAmountCents: 80_000 },
      { id: reopening.financialsId, grossRate: 100_000, invoiceStatus: "Paid", paidAmountCents: 100_000 },
    ].sort((a, b) => a.id.localeCompare(b.id)));
    await expect(Promise.all([
      prisma.invoicePayment.count({ where: { orgId: actor.orgId, financialsId: closing.financialsId } }),
      prisma.invoicePayment.count({ where: { orgId: actor.orgId, financialsId: reopening.financialsId } }),
    ])).resolves.toEqual(beforeCounts);
  });

  it("keeps ordinary dispatcher create and no-ledger reprice legal, but refuses create-as-Paid", async () => {
    actor.role = "dispatcher";
    const before = await Promise.all([
      prisma.load.count({ where: { orgId: actor.orgId } }),
      prisma.invoicePayment.count({ where: { orgId: actor.orgId } }),
    ]);
    const base = {
      customerName: `Dispatcher broker ${RUN}`,
      origin: "Atlanta GA",
      destination: "Nashville TN",
      paymentTerms: "Net 30",
    };

    const denied = await POST(post({
      ...base,
      financials: {
        invoiceStatus: "Paid",
        grossRate: 1_000,
        paidAmountCents: 1_000,
      },
    }));
    expect(denied.status).toBe(403);
    await expect(Promise.all([
      prisma.load.count({ where: { orgId: actor.orgId } }),
      prisma.invoicePayment.count({ where: { orgId: actor.orgId } }),
    ])).resolves.toEqual(before);

    const created = await POST(post({
      ...base,
      customerName: `Ordinary dispatcher broker ${RUN}`,
      financials: { invoiceStatus: "Pending", grossRate: 1_000 },
    }));
    expect(created.status).toBe(200);
    const createdBody = await created.json() as { id: string; financials: { id: string } };
    const repriced = await PUT(put({
      id: createdBody.id,
      financials: { grossRate: 1_200 },
    }));
    expect(repriced.status).toBe(200);
    await expect(prisma.financials.findUniqueOrThrow({
      where: { id: createdBody.financials.id },
      select: { grossRate: true },
    })).resolves.toEqual({ grossRate: 120_000 });
    await expect(prisma.invoicePayment.count({
      where: { orgId: actor.orgId, financialsId: createdBody.financials.id },
    })).resolves.toBe(0);
  });
});
