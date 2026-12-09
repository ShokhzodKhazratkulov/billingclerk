import { describe, expect, it } from "vitest";
import type { Load } from "@/lib/hooks/use-loads";
import {
  RECENTLY_PAID_WINDOW_DAYS,
  classifyBillingSections,
} from "@/lib/billing-sections";

const NOW = new Date("2026-07-15T18:00:00.000Z");

function load(
  id: string,
  invoiceStatus: string,
  options: {
    dueDate?: string | null;
    paidDate?: string | null;
    needsReview?: boolean;
    grossRate?: number;
    invoiceNumber?: string | null;
    paymentMethod?: "BILL" | "COD";
    paidAmountCents?: number | null;
    writeOffCents?: number | null;
  } = {}
): Load {
  return {
    id,
    customerName: `Payer ${id}`,
    customerId: null,
    customer: null,
    loadNumber: id,
    status: "Delivered",
    vehicleInfo: null,
    origin: null,
    destination: null,
    originAddress: null,
    destinationAddress: null,
    pickupDate: null,
    boardPosition: null,
    delayReason: null,
    delayedAt: null,
    deliveryDate: null,
    promisedDeliveryDate: null,
    distanceMiles: null,
    vehicleCount: null,
    dispatchDate: null,
    createdAt: "2026-07-01T00:00:00.000Z",
    paymentTerms: null,
    driverId: null,
    driver: null,
    driverAssigned: null,
    truckId: null,
    trailerId: null,
    truck: null,
    trailer: null,
    additionalNotes: null,
    vin: null,
    vehicleType: null,
    carrierName: null,
    carrierMC: null,
    sourceDocumentKey: null,
    contentHash: null,
    needsReview: options.needsReview ?? false,
    paymentMethod: options.paymentMethod ?? "BILL",
    financials: {
      id: `fin-${id}`,
      grossRate: options.grossRate ?? 100_00,
      driverPay: 0,
      netProfit: options.grossRate ?? 100_00,
      invoiceStatus,
      dueDate: options.dueDate ?? null,
      invoiceNumber: "invoiceNumber" in options ? (options.invoiceNumber ?? null) : `INV-${id}`,
      paidDate: options.paidDate ?? null,
      paidAmountCents: options.paidAmountCents ?? null,
      writeOffCents: options.writeOffCents ?? null,
    },
  };
}

function ids(rows: ReturnType<typeof classifyBillingSections>["upcoming"]["rows"]): string[] {
  return rows.map((row) => row.load.id);
}

describe("classifyBillingSections", () => {
  it("keeps due-today, future-due, and no-due billed rows in Upcoming Payments", () => {
    const result = classifyBillingSections([
      load("today", "Sent", { dueDate: "2026-07-15" }),
      load("future", "Invoiced", { dueDate: "2026-07-16" }),
      load("none", "Sent"),
    ], NOW);

    expect(ids(result.upcoming.rows)).toEqual(["today", "future", "none"]);
    expect(result.actionRequired.rows).toHaveLength(0);
  });

  it("moves due-yesterday and stored Overdue rows to Action Required with reasons", () => {
    const result = classifyBillingSections([
      load("past", "Sent", { dueDate: "2026-07-14" }),
      load("overdue", "Overdue", { dueDate: "2026-07-20" }),
    ], NOW);

    expect(ids(result.actionRequired.rows)).toEqual(["past", "overdue"]);
    expect(result.actionRequired.rows.map((row) => row.requiredAction)).toEqual([
      "Payment past due",
      "Invoice overdue",
    ]);
  });

  it("includes Paid rows at 30 days, excludes 31 days, and orders newest first", () => {
    expect(RECENTLY_PAID_WINDOW_DAYS).toBe(30);
    const result = classifyBillingSections([
      load("day-30", "Paid", { paidDate: "2026-06-15" }),
      load("day-31", "Paid", { paidDate: "2026-06-14" }),
      load("day-2", "Paid", { paidDate: "2026-07-13" }),
    ], NOW);

    expect(ids(result.recentlyPaid.rows)).toEqual(["day-2", "day-30"]);
  });

  it("keeps a paid invoice in Recently Paid with a separate document-review action", () => {
    const result = classifyBillingSections([
      load("review-paid", "Paid", {
        paidDate: "2026-07-14",
        needsReview: true,
      }),
    ], NOW);

    expect(ids(result.recentlyPaid.rows)).toEqual(["review-paid"]);
    expect(result.recentlyPaid.rows[0].requiredAction).toBe("Review extracted VIN and gross rate");
    expect(result.actionRequired.rows).toHaveLength(0);
    expect(result.upcoming.rows).toHaveLength(0);
  });

  it("sums each section in integer cents", () => {
    const result = classifyBillingSections([
      load("upcoming-a", "Sent", { dueDate: "2026-07-15", grossRate: 10_01 }),
      load("upcoming-b", "Invoiced", { grossRate: 20_02 }),
      load("action", "Overdue", { grossRate: 30_03 }),
      load("paid", "Paid", { paidDate: "2026-07-15", grossRate: 40_04 }),
    ], NOW);

    expect(result.upcoming.totalCents).toBe(30_03);
    expect(result.actionRequired.totalCents).toBe(30_03);
    expect(result.recentlyPaid.totalCents).toBe(40_04);
  });

  it("sums open sections at remaining balance while recently-paid reports cash received", () => {
    const result = classifyBillingSections([
      load("partial", "Sent", {
        grossRate: 100_00,
        paidAmountCents: 60_00,
        writeOffCents: 5_00,
      }),
      load("paid-cash", "Paid", {
        paidDate: "2026-07-15",
        grossRate: 100_00,
        paidAmountCents: 97_00,
        writeOffCents: 3_00,
      }),
    ], NOW);
    expect(result.upcoming.totalCents).toBe(35_00);
    expect(result.recentlyPaid.totalCents).toBe(97_00);
  });

  it("excludes COD loads from every section, even when Overdue or recently Paid", () => {
    const result = classifyBillingSections([
      load("cod-overdue", "Overdue", { dueDate: "2026-07-01", paymentMethod: "COD" }),
      load("cod-paid", "Paid", { paidDate: "2026-07-14", paymentMethod: "COD" }),
      load("cod-upcoming", "Sent", { dueDate: "2026-07-16", paymentMethod: "COD" }),
      load("cod-review", "Pending", { needsReview: true, paymentMethod: "COD" }),
      load("bill-control", "Sent", { dueDate: "2026-07-16" }),
    ], NOW);

    expect(ids(result.upcoming.rows)).toEqual(["bill-control"]);
    expect(result.actionRequired.rows).toHaveLength(0);
    expect(result.recentlyPaid.rows).toHaveLength(0);
  });

  it("treats an allocated Pending invoice as billed and ignores unbilled Pending rows", () => {
    const result = classifyBillingSections([
      load("allocated", "Pending", { invoiceNumber: "INV-ALLOCATED" }),
      load("unbilled", "Pending", { invoiceNumber: null }),
    ], NOW);

    expect(ids(result.upcoming.rows)).toEqual(["allocated"]);
  });
});
