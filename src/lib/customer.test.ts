import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock prisma so resolveCustomerId + customerARRollup run against controllable data.
// resolveCustomerId is read-then-write (findUnique, then create OR update) rather
// than a single upsert — a bare upsert's unconditional `update` can't branch on
// the EXISTING row's email (needed for the "fill only if empty" rule below).
const findUnique = vi.fn();
const findUniqueOrThrow = vi.fn();
const create = vi.fn();
const update = vi.fn();
const findMany = vi.fn();
const findOrgConfig = vi.fn();
// R2-F2 (D-2026-0829-2, C-7): resolveCustomerId now SAVEPOINT-wraps the
// create (house pattern) via `db.$executeRaw` tagged templates. This mocked
// `Db` is not a real Prisma client, so $executeRaw needs its own stub —
// nothing here asserts on its calls (that's customer.db.test.ts's job
// against a real Postgres connection); it only needs to resolve.
const executeRaw = vi.fn().mockResolvedValue(0);
vi.mock("@/lib/db", () => ({
  default: {
    customer: {
      findUnique: (...a: unknown[]) => findUnique(...a),
      findUniqueOrThrow: (...a: unknown[]) => findUniqueOrThrow(...a),
      create: (...a: unknown[]) => create(...a),
      update: (...a: unknown[]) => update(...a),
      findMany: (...a: unknown[]) => findMany(...a),
    },
    orgConfig: { findUnique: (...a: unknown[]) => findOrgConfig(...a) },
    $executeRaw: (...a: unknown[]) => executeRaw(...a),
  },
}));

import { resolveCustomerId, customerARRollup, shouldOverwriteTerms } from "./customer";
import prisma from "@/lib/db";

describe("shouldOverwriteTerms — broker-switch autofill (Q3 bug fix)", () => {
  it("fills an empty field", () => {
    expect(shouldOverwriteTerms("", "")).toBe(true);
  });
  it("overwrites a PREVIOUS broker's autofill on switch (the reported bug)", () => {
    // Broker A autofilled "Net 30"; switching to broker B must replace it.
    expect(shouldOverwriteTerms("Net 30", "Net 30")).toBe(true);
  });
  it("never clobbers an OCR/typed value (lastAuto empty, field non-empty)", () => {
    expect(shouldOverwriteTerms("Quick Pay 2%", "")).toBe(false);
  });
  it("never clobbers a value the user edited away from the autofill", () => {
    // Autofill wrote "Net 30", the dispatcher changed it to "Net 15".
    expect(shouldOverwriteTerms("Net 15", "Net 30")).toBe(false);
  });
  it("is whitespace-tolerant on both sides", () => {
    expect(shouldOverwriteTerms("  Net 30 ", "Net 30")).toBe(true);
    expect(shouldOverwriteTerms("   ", "anything")).toBe(true);
  });
});

describe("resolveCustomerId", () => {
  beforeEach(() => {
    findUnique.mockReset();
    findUniqueOrThrow.mockReset();
    create.mockReset();
    update.mockReset();
    executeRaw.mockReset().mockResolvedValue(0);
    findOrgConfig.mockReset().mockResolvedValue(null);
  });

  it("returns null for an empty / whitespace name (no customer row)", async () => {
    expect(await resolveCustomerId("org1", "   ", prisma)).toBeNull();
    expect(await resolveCustomerId("org1", null, prisma)).toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("creates on (orgId, trimmed name) and returns { id, status } (dedupe key + blocklist gate)", async () => {
    findUnique.mockResolvedValue(null);
    create.mockResolvedValue({ id: "cust1", status: "Active" });
    const broker = await resolveCustomerId("org1", "  TMC Logistics  ", prisma);
    // S2: the return shape is { id, status } — callers gate booking on status.
    expect(broker).toEqual({ id: "cust1", status: "Active" });
    expect(findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId_name: { orgId: "org1", name: "TMC Logistics" } } })
    );
    expect(create).toHaveBeenCalledWith(
      // AR-agent substrate: a new Customer defaults paymentTerms to "Net 30".
      expect.objectContaining({ data: { orgId: "org1", name: "TMC Logistics", paymentTerms: "Net 30" } })
    );
  });

  it("applies the org's configured invoice-document default to a new customer", async () => {
    findUnique.mockResolvedValue(null);
    findOrgConfig.mockResolvedValue({ value: '["signed-bol"]' });
    create.mockResolvedValue({ id: "cust-docs", status: "Active" });

    await resolveCustomerId("org1", "Document Broker", prisma);

    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ requiredInvoiceDocs: ["signed-bol"] }),
    }));
  });

  it("surfaces a Blocked broker's status so the caller can gate the booking (S2)", async () => {
    findUnique.mockResolvedValue({ id: "cust2", status: "Blocked", email: null });
    const broker = await resolveCustomerId("org1", "Bad Broker", prisma);
    expect(broker).toEqual({ id: "cust2", status: "Blocked" });
    // an existing match with nothing to fill (no email passed) never writes.
    expect(update).not.toHaveBeenCalled();
  });

  describe("Phase 1a delivery gap — brokerEmail", () => {
    it("create-with-valid-email: seeds email AND stamps emailSource='parsed' (OCR provenance) on a brand-new Customer", async () => {
      findUnique.mockResolvedValue(null);
      create.mockResolvedValue({ id: "cust3", status: "Active" });
      const broker = await resolveCustomerId("org1", "New Broker", prisma, "ap@broker.com");
      expect(broker).toEqual({ id: "cust3", status: "Active" });
      // The security gate depends on this stamp: an OCR-seeded email is "parsed"
      // (unverified) so invoice auto-send skips it until an owner confirms it.
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { orgId: "org1", name: "New Broker", paymentTerms: "Net 30", email: "ap@broker.com", emailSource: "parsed" },
        })
      );
    });

    it("match-fills-empty-email: fills the email AND stamps emailSource='parsed' (never trusted from OCR)", async () => {
      findUnique.mockResolvedValue({ id: "cust4", status: "Active", email: null });
      update.mockResolvedValue({ id: "cust4", status: "Active" });
      const broker = await resolveCustomerId("org1", "Existing Broker", prisma, "billing@broker.com");
      expect(broker).toEqual({ id: "cust4", status: "Active" });
      expect(update).toHaveBeenCalledWith({
        where: { id: "cust4" },
        data: { email: "billing@broker.com", emailSource: "parsed" },
        select: { id: true, status: true },
      });
    });

    it("match-NEVER-overwrites-existing: a non-empty existing email is never touched", async () => {
      findUnique.mockResolvedValue({ id: "cust5", status: "Active", email: "owner-curated@broker.com" });
      const broker = await resolveCustomerId("org1", "Existing Broker", prisma, "ocr-guess@broker.com");
      expect(broker).toEqual({ id: "cust5", status: "Active" });
      expect(update).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    });

    it("invalid-email-dropped-without-throw: a garbage OCR read is silently ignored on create", async () => {
      findUnique.mockResolvedValue(null);
      create.mockResolvedValue({ id: "cust6", status: "Active" });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      await expect(
        resolveCustomerId("org1", "Broker With Bad Email", prisma, "not-an-email")
      ).resolves.toEqual({ id: "cust6", status: "Active" });
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ data: { orgId: "org1", name: "Broker With Bad Email", paymentTerms: "Net 30" } })
      );
      expect(warnSpy).toHaveBeenCalled();
      warnSpy.mockRestore();
    });

    it("invalid-email-dropped-without-throw: a garbage OCR read never overwrites a match either", async () => {
      findUnique.mockResolvedValue({ id: "cust7", status: "Active", email: null });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const broker = await resolveCustomerId("org1", "Existing Broker", prisma, "garbled@@@ocr");
      expect(broker).toEqual({ id: "cust7", status: "Active" });
      expect(update).not.toHaveBeenCalled();
      warnSpy.mockRestore();
    });

    it("absent-email unchanged behavior: omitting the argument behaves exactly like today", async () => {
      findUnique.mockResolvedValue({ id: "cust8", status: "Active", email: null });
      const broker = await resolveCustomerId("org1", "Existing Broker", prisma);
      expect(broker).toEqual({ id: "cust8", status: "Active" });
      expect(update).not.toHaveBeenCalled();
    });

    it("absent-email unchanged behavior: null/empty-string email on create behaves like no email", async () => {
      findUnique.mockResolvedValue(null);
      create.mockResolvedValue({ id: "cust9", status: "Active" });
      await resolveCustomerId("org1", "Brand New", prisma, "");
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ data: { orgId: "org1", name: "Brand New", paymentTerms: "Net 30" } })
      );
      await resolveCustomerId("org1", "Brand New 2", prisma, null);
      expect(create).toHaveBeenLastCalledWith(
        expect.objectContaining({ data: { orgId: "org1", name: "Brand New 2", paymentTerms: "Net 30" } })
      );
    });

    it("a create-race (two first-sight loads for the same brand-new broker) recovers instead of throwing", async () => {
      // The old resolveCustomerId was a single atomic upsert — it could never
      // fail this way. Splitting into findUnique-then-create reopened a TOCTOU
      // window: both concurrent callers see existing===null, one create() wins,
      // the other hits the (orgId,name) unique constraint. That must recover
      // (re-read the winner's row), NOT bubble a P2002 up to the load-create
      // route (which would map it to a spurious 409 on an otherwise-good load).
      findUnique.mockResolvedValue(null);
      create.mockRejectedValue({ code: "P2002" });
      findUniqueOrThrow.mockResolvedValue({ id: "cust-winner", status: "Active", email: null });
      update.mockResolvedValue({ id: "cust-winner", status: "Active" });
      const broker = await resolveCustomerId("org1", "Race Broker", prisma, "ap@race.com");
      expect(broker).toEqual({ id: "cust-winner", status: "Active" });
      // The loser's email still gets a chance to fill the winner's empty email —
      // stamped "parsed" like every OCR-sourced fill (the auto-send gate reads it).
      expect(update).toHaveBeenCalledWith({
        where: { id: "cust-winner" },
        data: { email: "ap@race.com", emailSource: "parsed" },
        select: { id: true, status: true },
      });
    });

    it("a non-unique-violation create error still propagates (not silently swallowed)", async () => {
      findUnique.mockResolvedValue(null);
      const dbDown = new Error("connection reset");
      create.mockRejectedValue(dbDown);
      await expect(resolveCustomerId("org1", "Broker", prisma, "a@b.com")).rejects.toThrow("connection reset");
    });
  });
});

describe("customerARRollup — per-broker AR aggregation", () => {
  beforeEach(() => findMany.mockReset());

  it("sums open invoices and flags past-due by dueDate", async () => {
    const past = new Date("2000-01-01"); // clearly past due
    const future = new Date("2999-01-01"); // not due
    findMany.mockResolvedValue([
      {
        id: "c1", name: "TMC", email: "ar@tmc.com", phone: null, mcNumber: "MC123",
        paymentTerms: "Net 30", status: "Active",
        loads: [
          { financials: { grossRate: 100000, dueDate: past } },   // past due
          { financials: { grossRate: 50000, dueDate: future } },  // open, not due
          { financials: { grossRate: 25000, dueDate: null } },    // open, no due date
        ],
      },
    ]);
    const rollup = await customerARRollup("org1", prisma);
    expect(rollup).toHaveLength(1);
    const c = rollup[0];
    expect(c.openCount).toBe(3);
    expect(c.owedCents).toBe(175000);      // 100000 + 50000 + 25000
    expect(c.pastDueCount).toBe(1);
    expect(c.pastDueCents).toBe(100000);   // only the past-due one
    expect(c.oldestPastDueDays).toBeGreaterThan(9000); // year-2000 due date is very old
    expect(c.nextDueDays).toBeGreaterThan(300000);     // soonest upcoming = year-2999, far out
    expect(c.contactName).toBeUndefined();  // not provided in this mock row
  });

  it("nextDueDays is null when every open invoice is already past due (urgency lives in oldest)", async () => {
    const past = new Date("2000-01-01");
    findMany.mockResolvedValue([
      {
        id: "c3", name: "AllLate", contactName: null, email: null, phone: null, mcNumber: null,
        paymentTerms: null, status: "Active", blocklistNote: null,
        loads: [
          { financials: { grossRate: 100000, dueDate: past } }, // past due
          { financials: { grossRate: 50000, dueDate: null } },  // open, no due date → not "upcoming"
        ],
      },
    ]);
    const [c] = await customerARRollup("org1", prisma);
    expect(c.pastDueCount).toBe(1);
    expect(c.nextDueDays).toBeNull(); // nothing due in the future
  });

  it("sorts most-overdue-first (who to call first floats to the top)", async () => {
    const old = new Date("2010-01-01");
    const recent = new Date("2024-01-01");
    findMany.mockResolvedValue([
      { id: "current", name: "ZZ Current", contactName: null, email: null, phone: null, mcNumber: null, paymentTerms: null, status: "Active", blocklistNote: null, loads: [] },
      { id: "slightly", name: "BB Slightly", contactName: null, email: null, phone: null, mcNumber: null, paymentTerms: null, status: "Active", blocklistNote: null, loads: [{ financials: { grossRate: 1000, dueDate: recent } }] },
      { id: "worst", name: "AA Worst", contactName: null, email: null, phone: null, mcNumber: null, paymentTerms: null, status: "Active", blocklistNote: null, loads: [{ financials: { grossRate: 1000, dueDate: old } }] },
    ]);
    const rollup = await customerARRollup("org1", prisma);
    expect(rollup.map((r) => r.id)).toEqual(["worst", "slightly", "current"]);
  });

  it("returns zeros for a customer with no open invoices", async () => {
    findMany.mockResolvedValue([
      { id: "c2", name: "Empty", email: null, phone: null, mcNumber: null, paymentTerms: null, status: "Active", loads: [] },
    ]);
    const [c] = await customerARRollup("org1", prisma);
    expect(c.openCount).toBe(0);
    expect(c.owedCents).toBe(0);
    expect(c.pastDueCents).toBe(0);
    // P-C.2: empty broker has empty aggregates, not crashes.
    expect(c.aging).toEqual({ current: 0, d31_60: 0, d61_90: 0, d90plus: 0 });
    expect(c.avgDaysToPay).toBeNull();
    expect(c.onTimePct).toBeNull();
    expect(c.lifetimeLoads).toBe(0);
    expect(c.lifetimeRevenueCents).toBe(0);
    expect(c.lastPaidDate).toBeNull();
    expect(c.loads).toEqual([]);
  });

  it("rolls up the remaining balance after receipts and approved write-offs", async () => {
    findMany.mockResolvedValue([{
      id: "c4", name: "Partial", contactName: null, email: null, phone: null, mcNumber: null,
      paymentTerms: null, status: "Active", blocklistNote: null,
      loads: [{
        id: "partial", loadNumber: "P-1", status: "Delivered", paymentMethod: "BILL",
        origin: "A", destination: "B",
        financials: {
          grossRate: 100000,
          paidAmountCents: 60000,
          writeOffCents: 5000,
          dueDate: new Date("2000-01-01"),
          paidDate: null,
          invoiceStatus: "Overdue",
          invoiceNumber: "INV-P",
          paymentReference: null,
        },
      }],
    }]);
    const [customer] = await customerARRollup("org1", prisma);
    expect(customer).toMatchObject({ owedCents: 35000, pastDueCents: 35000 });
    expect(customer.aging.d90plus).toBe(35000);
  });
});

describe("customerARRollup — P-C.2 command-center aggregates", () => {
  beforeEach(() => findMany.mockReset());

  function dueFromNow(days: number): Date {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + days);
    return d;
  }

  it("buckets OPEN invoices by days-past-due (0-30/31-60/61-90/90+)", async () => {
    findMany.mockResolvedValue([
      {
        id: "c1", name: "Aged", contactName: null, email: null, phone: null, mcNumber: null,
        paymentTerms: null, status: "Active", blocklistNote: null,
        loads: [
          { id: "l1", loadNumber: "1", status: "Delivered", origin: "A", destination: "B",
            financials: { grossRate: 10000, dueDate: dueFromNow(-5), paidDate: null, invoiceStatus: "Invoiced", invoiceNumber: "INV-1" } }, // 5d late → current(0-30)
          { id: "l2", loadNumber: "2", status: "Delivered", origin: "A", destination: "B",
            financials: { grossRate: 20000, dueDate: dueFromNow(-45), paidDate: null, invoiceStatus: "Sent", invoiceNumber: null } }, // 45d → 31-60
          { id: "l3", loadNumber: "3", status: "Delivered", origin: "A", destination: "B",
            financials: { grossRate: 30000, dueDate: dueFromNow(-75), paidDate: null, invoiceStatus: "Overdue", invoiceNumber: null } }, // 75d → 61-90
          { id: "l4", loadNumber: "4", status: "Delivered", origin: "A", destination: "B",
            financials: { grossRate: 40000, dueDate: dueFromNow(-120), paidDate: null, invoiceStatus: "Invoiced", invoiceNumber: "INV-4" } }, // 120d → 90+
        ],
      },
    ]);
    const [c] = await customerARRollup("org1", prisma);
    expect(c.aging.current).toBe(10000);
    expect(c.aging.d31_60).toBe(20000);
    expect(c.aging.d61_90).toBe(30000);
    expect(c.aging.d90plus).toBe(40000);
    // aging buckets sum back to owed (all 4 are open).
    expect(c.aging.current + c.aging.d31_60 + c.aging.d61_90 + c.aging.d90plus).toBe(c.owedCents);
    expect(c.lifetimeLoads).toBe(4);
    expect(c.lifetimeRevenueCents).toBe(100000);
  });

  it("computes avgDaysToPay + onTimePct + lastPaidDate over PAID invoices only", async () => {
    const paidLate = { dueDate: new Date("2026-01-10"), paidDate: new Date("2026-01-20") }; // +10d late
    const paidEarly = { dueDate: new Date("2026-02-10"), paidDate: new Date("2026-02-04") }; // -6d early (on time)
    findMany.mockResolvedValue([
      {
        id: "c1", name: "Payer", contactName: null, email: null, phone: null, mcNumber: null,
        paymentTerms: null, status: "Active", blocklistNote: null,
        loads: [
          { id: "p1", loadNumber: "1", status: "Delivered", origin: "A", destination: "B",
            financials: { grossRate: 10000, ...paidLate, invoiceStatus: "Paid", invoiceNumber: "INV-1" } },
          { id: "p2", loadNumber: "2", status: "Delivered", origin: "A", destination: "B",
            financials: { grossRate: 20000, ...paidEarly, invoiceStatus: "Paid", invoiceNumber: "INV-2" } },
          // an OPEN one must NOT affect pay-behavior stats
          { id: "o1", loadNumber: "3", status: "Delivered", origin: "A", destination: "B",
            financials: { grossRate: 5000, dueDate: new Date("2999-01-01"), paidDate: null, invoiceStatus: "Sent", invoiceNumber: null } },
        ],
      },
    ]);
    const [c] = await customerARRollup("org1", prisma);
    expect(c.avgDaysToPay).toBe(2);          // mean(+10, -6) = 2
    expect(c.onTimePct).toBe(50);            // 1 of 2 paid on/before due
    expect(c.lastPaidDate).toBe(new Date("2026-02-04").toISOString()); // most recent paidDate
    expect(c.openCount).toBe(1);             // only the unpaid one is open
    expect(c.owedCents).toBe(5000);
    expect(c.lifetimeLoads).toBe(3);         // all three count toward lifetime
    expect(c.lifetimeRevenueCents).toBe(35000);
  });

  it("retains issued cancelled debt without changing operational lifetime revenue", async () => {
    // A cancelled load was never revenue (the freight was never hauled) — it must
    // not inflate owed / aging / pastDue / lifetimeRevenue or the broker's rank.
    // It DOES stay in the drill-down list + lifetimeLoads count (the broker booked
    // it). Prod has 0 Cancelled loads here today, so these numbers are unchanged.
    findMany.mockResolvedValue([
      {
        id: "c1", name: "MixedBroker", contactName: null, email: null, phone: null, mcNumber: null,
        paymentTerms: null, status: "Active", blocklistNote: null,
        loads: [
          { id: "live", loadNumber: "1", status: "Delivered", origin: "A", destination: "B",
            financials: { grossRate: 100000, dueDate: new Date("2000-01-01"), paidDate: null, invoiceStatus: "Overdue", invoiceNumber: "INV-1" } }, // open + past-due
          { id: "cancelled", loadNumber: "2", status: "Cancelled", origin: "A", destination: "B",
            financials: { grossRate: 500000, dueDate: new Date("2000-01-01"), paidDate: null, invoiceStatus: "Overdue", invoiceNumber: null } }, // stale Overdue, must be ignored for money
        ],
      },
    ]);
    const [c] = await customerARRollup("org1", prisma);
    expect(c.owedCents).toBe(600000);          // The invoice survives operational cancellation
    expect(c.pastDueCents).toBe(600000);
    expect(c.pastDueCount).toBe(2);
    expect(c.aging.d90plus).toBe(600000);
    expect(c.lifetimeRevenueCents).toBe(100000); // "a cancelled load was never revenue"
    // …but the drill-down + lifetimeLoads still show BOTH loads (the broker booked them).
    expect(c.lifetimeLoads).toBe(2);
    expect(c.loads.map((l) => l.id).sort()).toEqual(["cancelled", "live"]);
  });
});
