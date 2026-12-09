/**
 * P-DASH.0 — ingestion-field coercion + stamp-idempotency tests. These guard the
 * subtle rules that don't show up in tsc: a blank field must mean UNSET (null),
 * not 0; an OCR date string must become a real Date or null (never Invalid Date);
 * and the sentAt/invoicedAt stamps must fire exactly once (re-saving must not
 * reset the clock and corrupt Billing-Lag).
 *
 * The validation-schema rules are tested against the real zod schemas. The
 * stamp-once rules are tested against the exact boolean predicates used in the
 * routes (kept in sync with src/app/api/loads/route.ts + src/lib/invoice.ts).
 */
import { describe, it, expect } from "vitest";
import { driverCreateSchema, loadCreateSchema } from "@/lib/validation";

describe("weeklyCarCapacity coercion (blank = unset, not 0)", () => {
  it("empty string → null (NOT 0 — a 0 would read as 'target 0 cars/week')", () => {
    const r = driverCreateSchema.parse({ name: "Mike", weeklyCarCapacity: "" });
    expect(r.weeklyCarCapacity).toBeNull();
  });
  it("0 → null (a 0-target driver is unset; guards util %=actual/0)", () => {
    expect(driverCreateSchema.parse({ name: "Mike", weeklyCarCapacity: 0 }).weeklyCarCapacity).toBeNull();
    expect(driverCreateSchema.parse({ name: "Mike", weeklyCarCapacity: "0" }).weeklyCarCapacity).toBeNull();
  });
  it("rejects an over-INT4 / absurd value (clean 400, not a DB 500)", () => {
    expect(() => driverCreateSchema.parse({ name: "Mike", weeklyCarCapacity: 2_147_483_648 })).toThrow();
  });
  it("absent → undefined (field simply not set)", () => {
    const r = driverCreateSchema.parse({ name: "Mike" });
    expect(r.weeklyCarCapacity).toBeUndefined();
  });
  it("numeric string → integer", () => {
    const r = driverCreateSchema.parse({ name: "Mike", weeklyCarCapacity: "9" });
    expect(r.weeklyCarCapacity).toBe(9);
  });
  it("rejects negative", () => {
    expect(() => driverCreateSchema.parse({ name: "Mike", weeklyCarCapacity: "-3" })).toThrow();
  });
});

describe("distanceMiles coercion (blank = unset, not 0)", () => {
  it("empty string → null (a 0-mile load would pollute RPM)", () => {
    const r = loadCreateSchema.parse({ distanceMiles: "" });
    expect(r.distanceMiles).toBeNull();
  });
  it("0 → null (matches bot parseMilesOrNull n>0; a stored 0 = $X/0mi RPM pollution)", () => {
    expect(loadCreateSchema.parse({ distanceMiles: 0 }).distanceMiles).toBeNull();
    expect(loadCreateSchema.parse({ distanceMiles: "0" }).distanceMiles).toBeNull();
  });
  it("rejects an over-INT4 / absurd mileage (clean 400, not a DB 500)", () => {
    expect(() => loadCreateSchema.parse({ distanceMiles: 2_147_483_648 })).toThrow();
    expect(() => loadCreateSchema.parse({ distanceMiles: 50_000 })).toThrow(); // >20k cap
  });
  it("numeric string → integer", () => {
    const r = loadCreateSchema.parse({ distanceMiles: "1240" });
    expect(r.distanceMiles).toBe(1240);
  });
  it("number passes through", () => {
    const r = loadCreateSchema.parse({ distanceMiles: 800 });
    expect(r.distanceMiles).toBe(800);
  });
  it("rejects negative miles", () => {
    expect(() => loadCreateSchema.parse({ distanceMiles: -5 })).toThrow();
  });
});

describe("vehicleCount coercion (blank → DB default 1, never 0/null)", () => {
  it("empty string → 1 (use the DB default, not 0/null)", () => {
    expect(loadCreateSchema.parse({ vehicleCount: "" }).vehicleCount).toBe(1);
  });
  it("absent → undefined (Prisma then applies the column default 1)", () => {
    expect(loadCreateSchema.parse({}).vehicleCount).toBeUndefined();
  });
  it("numeric string → integer", () => {
    expect(loadCreateSchema.parse({ vehicleCount: "9" }).vehicleCount).toBe(9);
  });
  it("rejects 0 (min 1) and over-cap (>12)", () => {
    expect(() => loadCreateSchema.parse({ vehicleCount: 0 })).toThrow();
    expect(() => loadCreateSchema.parse({ vehicleCount: 13 })).toThrow();
  });
});

describe("swept text fields accepted on load create (carrierMC, addresses, notes)", () => {
  it("carrierMC + addresses + specialInstructions pass through", () => {
    const r = loadCreateSchema.parse({
      carrierMC: "MC-123456",
      originAddress: "123 Pickup St",
      destinationAddress: "456 Drop Ave",
      specialInstructions: "Gate code 4242",
    });
    expect(r.carrierMC).toBe("MC-123456");
    expect(r.originAddress).toBe("123 Pickup St");
    expect(r.destinationAddress).toBe("456 Drop Ave");
    expect(r.specialInstructions).toBe("Gate code 4242");
  });
});

describe("date fields accepted as strings at the boundary (coerced to Date at the route)", () => {
  it("promisedDeliveryDate YYYY-MM-DD string is accepted", () => {
    expect(loadCreateSchema.parse({ promisedDeliveryDate: "2026-07-15" }).promisedDeliveryDate).toBe("2026-07-15");
  });
  it("pickupDate + deliveryDate now accepted on load create (were dropped before P-DASH.0 hardening)", () => {
    const r = loadCreateSchema.parse({ pickupDate: "2026-07-10", deliveryDate: "2026-07-13" });
    expect(r.pickupDate).toBe("2026-07-10");
    expect(r.deliveryDate).toBe("2026-07-13");
  });
  it("absent → undefined for all three", () => {
    const r = loadCreateSchema.parse({});
    expect(r.promisedDeliveryDate).toBeUndefined();
    expect(r.pickupDate).toBeUndefined();
    expect(r.deliveryDate).toBeUndefined();
  });
});

/** stampDeliveryDate predicate from loads/route.ts PUT (P-DASH.0 hardening): the
 *  now()-stamp on mark-Delivered must be SUPPRESSED when the body carries an
 *  explicit deliveryDate, so the real date wins over the timestamp. */
function stampDeliveryDate(args: { isBecomingDelivered: boolean; currentDeliveryDate: Date | null; bodyDeliveryDate: string | null | undefined }): boolean {
  return args.isBecomingDelivered && !args.currentDeliveryDate && args.bodyDeliveryDate == null;
}

describe("deliveryDate auto-stamp yields to an explicit body value", () => {
  it("stamps now() when becoming Delivered with no prior + no body date", () => {
    expect(stampDeliveryDate({ isBecomingDelivered: true, currentDeliveryDate: null, bodyDeliveryDate: null })).toBe(true);
  });
  it("does NOT stamp when the body carries a real deliveryDate (that date wins)", () => {
    expect(stampDeliveryDate({ isBecomingDelivered: true, currentDeliveryDate: null, bodyDeliveryDate: "2026-07-13" })).toBe(false);
  });
  it("does NOT stamp when a delivery date already exists", () => {
    expect(stampDeliveryDate({ isBecomingDelivered: true, currentDeliveryDate: new Date("2026-07-01"), bodyDeliveryDate: null })).toBe(false);
  });
});

// ── Route-level invariants (predicates mirrored from the handlers) ──

/** sentAt stamp predicate from src/app/api/loads/route.ts. Stamp ONLY when the
 *  PUT flips status to Sent AND the row wasn't already Sent AND has no prior
 *  stamp — so re-saving a Sent invoice never resets the clock. */
function becomingSent(incomingStatus: string | null | undefined, cur: { invoiceStatus?: string; sentAt?: Date | null }): boolean {
  return incomingStatus === "Sent" && cur.invoiceStatus !== "Sent" && !cur.sentAt;
}

describe("sentAt stamps exactly once", () => {
  it("stamps on the first Sent transition", () => {
    expect(becomingSent("Sent", { invoiceStatus: "Invoiced", sentAt: null })).toBe(true);
  });
  it("does NOT re-stamp a row already Sent (clock preserved)", () => {
    expect(becomingSent("Sent", { invoiceStatus: "Sent", sentAt: new Date("2026-01-01") })).toBe(false);
  });
  it("does NOT re-stamp when a prior sentAt exists even if status drifted", () => {
    expect(becomingSent("Sent", { invoiceStatus: "Overdue", sentAt: new Date("2026-01-01") })).toBe(false);
  });
  it("no stamp when the PUT isn't setting Sent", () => {
    expect(becomingSent("Paid", { invoiceStatus: "Sent", sentAt: null })).toBe(false);
    expect(becomingSent(undefined, { invoiceStatus: "Invoiced", sentAt: null })).toBe(false);
  });
});

/** invoicedAt is stamped at the atomic claim in src/lib/invoice.ts, which fires
 *  ONLY for a row not already in an ALREADY state. Mirror that guard. */
const ALREADY = ["Invoiced", "Sent", "Overdue", "Paid"];
function willStampInvoicedAt(currentStatus: string): boolean {
  return !ALREADY.includes(currentStatus);
}

describe("invoicedAt stamps only on the fresh invoice claim", () => {
  it("stamps a Pending load being invoiced", () => {
    expect(willStampInvoicedAt("Pending")).toBe(true);
  });
  it("never re-stamps an already-invoiced/sent/paid load", () => {
    for (const s of ALREADY) expect(willStampInvoicedAt(s)).toBe(false);
  });
});

/** Per-key money fallback from loads/route.ts PUT — a PARTIAL financials patch
 *  (gross-only or pay-only, e.g. from the LoadDrawer) must keep the OTHER persisted
 *  value, NOT read an absent key as 0. Mirrors the grossCents/explicitDriverPayCents
 *  computation so the ledger-corruption regression can't come back. */
function moneyFallbackCents(
  financials: { grossRate?: unknown; driverPay?: unknown } | null | undefined,
  current: { grossRate: number; driverPay: number }
): { grossCents: number; payCents: number } {
  const toCents = (d: unknown) => {
    const n = typeof d === "string" ? parseFloat((d as string).replace(/[$,]/g, "")) : (d as number);
    return Number.isFinite(n) ? Math.round(n * 100) : 0;
  };
  return {
    grossCents: financials?.grossRate != null ? toCents(financials.grossRate) : current.grossRate,
    payCents: financials?.driverPay != null ? toCents(financials.driverPay) : current.driverPay,
  };
}

describe("partial financials patch preserves the unsent money field (route per-key fallback)", () => {
  const current = { grossRate: 100_000, driverPay: 70_000 }; // $1000 gross / $700 pay

  it("gross-only edit keeps the existing driver pay (does NOT zero it)", () => {
    const r = moneyFallbackCents({ grossRate: "1200" }, current);
    expect(r.grossCents).toBe(120_000);
    expect(r.payCents).toBe(70_000); // preserved, not 0
  });
  it("pay-only edit keeps the existing gross (does NOT read it as 0)", () => {
    const r = moneyFallbackCents({ driverPay: "800" }, current);
    expect(r.grossCents).toBe(100_000); // preserved, not 0
    expect(r.payCents).toBe(80_000);
  });
  it("both sent → both convert from the body", () => {
    const r = moneyFallbackCents({ grossRate: "1500", driverPay: "900" }, current);
    expect(r).toEqual({ grossCents: 150_000, payCents: 90_000 });
  });
  it("no financials object → both fall back to current", () => {
    const r = moneyFallbackCents(null, current);
    expect(r).toEqual({ grossCents: 100_000, payCents: 70_000 });
  });
});

// Mirror of the route's UNASSIGN normalization (PUT /api/loads). A caller clears the
// driver with driverId "" (board drag-to-Unassigned + table inline "Clear assignment").
// "" must NOT reach the FK column (Postgres 23503 → 500) and must NOT be treated as
// "absent" (which would keep the old driver's settlement split). The route: coerces
// "" → null, re-derives the split with NO driver, marks it a driver change so the
// recompute persists, and writes driverId:null explicitly (the null-drop filter would
// otherwise leave the old driver in place). These pure helpers mirror that logic.
function resolveDriverForSettle(
  bodyDriverId: string | null | undefined,
  currentDriverId: string | null
): { driverCleared: boolean; settleDriverId: string | null; driverChanged: boolean; writesNull: boolean } {
  const driverCleared = bodyDriverId === "";
  const normalized = driverCleared ? null : bodyDriverId; // "" → null
  const settleDriverId = driverCleared ? null : (normalized || currentDriverId);
  const driverChanged =
    (driverCleared && !!currentDriverId) ||
    (normalized != null && normalized !== currentDriverId);
  return { driverCleared, settleDriverId, driverChanged, writesNull: driverCleared };
}

describe("unassign normalization (route: driverId '' is a real clear, never an FK '')", () => {
  it("clearing an assigned load: settles with NO driver, counts as a change, writes null", () => {
    const r = resolveDriverForSettle("", "drv_1");
    expect(r.driverCleared).toBe(true);
    expect(r.settleDriverId).toBeNull(); // not "drv_1" — old driver's margin dropped
    expect(r.driverChanged).toBe(true);  // so the recomputed split persists
    expect(r.writesNull).toBe(true);     // explicit driverId:null hits the column, not ""
  });
  it("clearing an already-unassigned load: a no-op change (nothing to remove)", () => {
    const r = resolveDriverForSettle("", null);
    expect(r.settleDriverId).toBeNull();
    expect(r.driverChanged).toBe(false); // no driver was there to drop
  });
  it("reassigning to a new driver: settles with the NEW id, counts as a change", () => {
    const r = resolveDriverForSettle("drv_2", "drv_1");
    expect(r.driverCleared).toBe(false);
    expect(r.settleDriverId).toBe("drv_2");
    expect(r.driverChanged).toBe(true);
    expect(r.writesNull).toBe(false);
  });
  it("driver absent from body: keeps the current driver, no change, no null write", () => {
    const r = resolveDriverForSettle(undefined, "drv_1");
    expect(r.settleDriverId).toBe("drv_1");
    expect(r.driverChanged).toBe(false);
    expect(r.writesNull).toBe(false);
  });
  it("re-sending the SAME driver: not a change (idempotent)", () => {
    const r = resolveDriverForSettle("drv_1", "drv_1");
    expect(r.driverChanged).toBe(false);
  });
});
