import { describe, expect, it } from "vitest";
import { loadCreateSchema, loadFormSchema, vehicleCollectionUpdateSchema } from "./validation";
import { defaultsFrom } from "./load-review-form-defaults";
import { localCalendarDay, validDateRange } from "./date-utils";
import { validLoadSchedule } from "./load-schedule";
import { dispatchQueueHref, parseDispatchFilters, applyDispatchFilters } from "./dispatch-filters";
import { applyBillingFilters, parseBillingFilters } from "./billing-filters";

describe("smoke audit write boundaries", () => {
  const vin = "1HGCM82633A004352";
  it("rejects repeated full VINs at form, create and collection-update boundaries", () => {
    const vehicles = [{ rawVin: vin }, { rawVin: ` ${vin.toLowerCase()} ` }];
    expect(loadCreateSchema.safeParse({ vehicles }).success).toBe(false);
    expect(vehicleCollectionUpdateSchema.safeParse({ loadId: "l", expectedOrderUpdatedAt: new Date().toISOString(), vehicles }).success).toBe(false);
    const form = { ...defaultsFrom(null, undefined), origin: "Austin, TX", destination: "Dallas, TX", grossRate: "100", driverPay: "0", paymentMethod: "BILL", vehicles };
    expect(loadFormSchema.safeParse(form).success).toBe(false);
    expect(loadFormSchema.safeParse({ ...form, vehicles: [{ rawVin: "partial" }, { vehicleInfo: "2026 Test Car" }] }).success).toBe(true);
  });
  it("rejects delivery before pickup, allowing same-day schedules and omitted bounds", () => {
    expect(loadCreateSchema.safeParse({ pickupDate: "2026-09-15", deliveryDate: "2026-09-14" }).success).toBe(false);
    expect(loadCreateSchema.safeParse({ pickupDate: "2026-09-15", deliveryDate: "2026-09-15" }).success).toBe(true);
    expect(validLoadSchedule(new Date("2026-09-15T20:00:00Z"), "2026-09-15")).toBe(true);
    expect(validDateRange("2026-09-15", "2026-09-14")).toBe(false);
    expect(validDateRange("2026-02-30", "")).toBe(false);
  });
  it("fresh Today respects the local day across UTC midnight", () => {
    const now = new Date("2026-09-15T01:30:00Z");
    expect(localCalendarDay(now, "America/New_York")).toBe("2026-09-14");
    expect(localCalendarDay(now, "Asia/Tashkent")).toBe("2026-09-15");
  });
});

describe("dashboard queue links", () => {
  const now = Date.parse("2026-09-14T12:00:00Z");
  it("opens the full late queue, including delivery delays and excluding completed loads", () => {
    const href = new URL(dispatchQueueHref({ dateWindow: { kind: "late" } }), "http://localhost");
    expect(href.searchParams.get("view")).toBe("all");
    const filters = parseDispatchFilters(href.searchParams.get("f")!)!;
    const rows = [{ status: "Pending", pickupDate: "2026-09-13" }, { status: "InTransit", deliveryDate: "2026-09-13" }, { status: "Delivered", deliveryDate: "2026-09-13" }];
    expect(applyDispatchFilters(rows, filters, now)).toEqual(rows.slice(0, 2));
  });
  it("the 31+ queue excludes 30-day and paid invoices but preserves cancelled issued debt", () => {
    const rows = [
      { createdAt: "2026-01-01", status: "Delivered", financials: { grossRate: 10000, invoiceStatus: "Sent", dueDate: "2026-08-14" } },
      { createdAt: "2026-01-01", status: "Delivered", financials: { grossRate: 10000, invoiceStatus: "Sent", dueDate: "2026-08-15" } },
      { createdAt: "2026-01-01", status: "Delivered", financials: { grossRate: 10000, invoiceStatus: "Paid", dueDate: "2026-08-14" } },
      { createdAt: "2026-01-01", status: "Cancelled", financials: { grossRate: 10000, invoiceStatus: "Sent", dueDate: "2026-08-14" } },
    ];
    expect(applyBillingFilters(rows, parseBillingFilters('{"dueDateWindow":{"kind":"overdue31"}}')!, now)).toEqual([rows[0], rows[3]]);
  });
});
