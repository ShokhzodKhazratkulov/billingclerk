// Split from validation.test.ts (LOC ceiling ratchet) — load-domain schema
// tests only. See validation.test.ts for the remaining (non-load) schemas.
import { describe, it, expect } from "vitest";
import {
  driverCreateSchema,
  loadCreateSchema,
  loadUpdateSchema,
  loadFormSchema,
  customerCreateSchema,
} from "./validation";

describe("customerCreateSchema — Contact Book fields", () => {
  it("accepts the minimal contact (name only)", () => {
    expect(customerCreateSchema.safeParse({ name: "RXO" }).success).toBe(true);
  });
  it("accepts full Ship.Cars-style contact (multi email/phone, address, zip, USDOT, notes)", () => {
    const r = customerCreateSchema.safeParse({
      name: "Syngin Technology", contactName: "Carianne",
      email: "ap@syngin.com", emails: ["pod@syngin.com", ""], phones: ["(813) 328-3287"],
      address: "100 North Ashley Drive, Tampa, FL", zip: "33606", usDot: "1234567",
      paymentTerms: "Net 30", notes: "POD must be attached",
    });
    expect(r.success).toBe(true);
  });
  it("rejects an invalid extra email", () => {
    expect(customerCreateSchema.safeParse({ name: "X", emails: ["not-an-email"] }).success).toBe(false);
  });
  it("caps the extra emails/phones arrays (a paste can't balloon the row)", () => {
    const many = Array.from({ length: 11 }, (_, i) => `e${i}@x.com`);
    expect(customerCreateSchema.safeParse({ name: "X", emails: many }).success).toBe(false);
  });
  it("empty primary email is allowed (literal '')", () => {
    expect(customerCreateSchema.safeParse({ name: "X", email: "" }).success).toBe(true);
  });
});

describe("driverCreateSchema", () => {
  it("accepts a valid driver", () => {
    const r = driverCreateSchema.safeParse({ name: "Mike", marginPercent: 30 });
    expect(r.success).toBe(true);
  });
  it("rejects a missing name", () => {
    expect(driverCreateSchema.safeParse({ marginPercent: 20 }).success).toBe(false);
  });
  it("rejects an out-of-range margin (was silently 0 before)", () => {
    expect(driverCreateSchema.safeParse({ name: "X", marginPercent: 150 }).success).toBe(false);
    expect(driverCreateSchema.safeParse({ name: "X", marginPercent: -5 }).success).toBe(false);
  });
  it("coerces a numeric string margin", () => {
    const r = driverCreateSchema.safeParse({ name: "X", marginPercent: "30" });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.marginPercent).toBe(30);
  });
  it("rejects malformed profile date-days instead of silently clearing them", () => {
    expect(driverCreateSchema.safeParse({ name: "X", licenseExpiration: "not-a-date" }).success)
      .toBe(false);
    expect(driverCreateSchema.safeParse({ name: "X", hireDate: "not-a-date" }).success)
      .toBe(false);
  });
  it.each(["2026-02-31", "2026-06-01T23:00:00-07:00"])(
    "rejects impossible or timestamp-shaped profile date %s",
    (hireDate) => {
      expect(driverCreateSchema.safeParse({ name: "X", hireDate }).success).toBe(false);
    }
  );
  it("accepts a real leap-day profile date", () => {
    expect(driverCreateSchema.safeParse({ name: "X", hireDate: "2028-02-29" }).success)
      .toBe(true);
  });
  it("accepts canonical asset links and rejects legacy free-text equipment", () => {
    expect(driverCreateSchema.safeParse({ name: "X", truckId: "truck_1", trailerId: "trailer_1" }).success)
      .toBe(true);
    expect(driverCreateSchema.safeParse({ name: "X", truckNumber: "101" }).success).toBe(false);
    expect(driverCreateSchema.safeParse({ name: "X", trailerType: "Open" }).success).toBe(false);
    expect(driverCreateSchema.safeParse({ name: "X", unitCount: 7 }).success).toBe(false);
  });
});

describe("loadCreateSchema", () => {
  it("accepts dollars as number or string for grossRate", () => {
    expect(loadCreateSchema.safeParse({ grossRate: 1450 }).success).toBe(true);
    expect(loadCreateSchema.safeParse({ grossRate: "$1,450.00" }).success).toBe(true);
  });
  it("rejects a wrong-typed money field (object)", () => {
    expect(loadCreateSchema.safeParse({ grossRate: { evil: true } }).success).toBe(false);
  });
  // P0 — money boundary guards (the validation layer is the first line; money.ts
  // is the second). Negative money and driver overpay must be rejected at 400.
  it("rejects a negative grossRate", () => {
    expect(loadCreateSchema.safeParse({ grossRate: -500 }).success).toBe(false);
    expect(loadCreateSchema.safeParse({ grossRate: "-500" }).success).toBe(false);
  });
  it.each(["1200 USD / 2 cars", "12-15-2026", "1200garbage", "1,2,3"])(
    "rejects malformed full-string money %s",
    (grossRate) => {
      expect(loadCreateSchema.safeParse({ grossRate }).success).toBe(false);
    }
  );
  it("rejects a negative driverPay inside financials", () => {
    expect(loadCreateSchema.safeParse({ financials: { grossRate: 1000, driverPay: -1 } }).success).toBe(false);
  });
  it("rejects driverPay greater than grossRate", () => {
    expect(loadCreateSchema.safeParse({ financials: { grossRate: 1000, driverPay: 1500 } }).success).toBe(false);
  });
  it("accepts driverPay equal to or below grossRate", () => {
    expect(loadCreateSchema.safeParse({ financials: { grossRate: 1000, driverPay: 1000 } }).success).toBe(true);
    expect(loadCreateSchema.safeParse({ financials: { grossRate: 1000, driverPay: 700 } }).success).toBe(true);
  });

  it("preserves bounded additional notes on create and update", () => {
    expect(loadCreateSchema.parse({ additionalNotes: "Call before pickup" }).additionalNotes)
      .toBe("Call before pickup");
    expect(loadUpdateSchema.parse({ id: "l1", additionalNotes: "PO confirmed" }).additionalNotes)
      .toBe("PO confirmed");
    expect(loadUpdateSchema.safeParse({ id: "l1", additionalNotes: "x".repeat(2001) }).success)
      .toBe(false);
  });

  it("loudly rejects ad-hoc load equipment on create and update", () => {
    for (const field of ["truckId", "trailerId"] as const) {
      const create = loadCreateSchema.safeParse({ [field]: "asset_1" });
      expect(create.success).toBe(false);
      const update = loadUpdateSchema.safeParse({ id: "load_1", [field]: "asset_1" });
      expect(update.success).toBe(false);
    }
  });

  it.each(["loadId", "grossRate", "invoiceStatus", "vehicleRemovalReason", "contentHash"])(
    "rejects create-only alias %s on update instead of passing it to Prisma",
    (field) => {
      expect(loadUpdateSchema.safeParse({ id: "load_1", [field]: "legacy-value" }).success)
        .toBe(false);
    }
  );
});

describe("loadCreateSchema/loadUpdateSchema.paymentMethod — BILL|COD enum (owner rule)", () => {
  // OWNER RULE (locked): payment method is the app-validated "BILL" | "COD" union.
  // z.enum is the API-edge gate — any other value is a clean 400, mirroring the
  // Load.paymentMethod String union in schema.prisma.
  it("accepts BILL and COD on create", () => {
    expect(loadCreateSchema.safeParse({ paymentMethod: "BILL" }).success).toBe(true);
    expect(loadCreateSchema.safeParse({ paymentMethod: "COD" }).success).toBe(true);
  });
  it("rejects any other value (garbage 400s at the edge, never reaches the DB)", () => {
    expect(loadCreateSchema.safeParse({ paymentMethod: "cash" }).success).toBe(false);
    expect(loadCreateSchema.safeParse({ paymentMethod: "bill" }).success).toBe(false); // case-sensitive
    expect(loadCreateSchema.safeParse({ paymentMethod: "" }).success).toBe(false);
    expect(loadCreateSchema.safeParse({ paymentMethod: 1 }).success).toBe(false);
  });
  it("is OPTIONAL — an omitted paymentMethod is legal (keeps the DB default BILL)", () => {
    expect(loadCreateSchema.safeParse({ customerName: "Acme" }).success).toBe(true);
  });
  it("loadUpdateSchema inherits the same enum via .partial()", () => {
    expect(loadUpdateSchema.safeParse({ id: "l1", paymentMethod: "COD" }).success).toBe(true);
    expect(loadUpdateSchema.safeParse({ id: "l1", paymentMethod: "wire" }).success).toBe(false);
  });
});

/**
 * Lost-load fix (#31579-66768): a dispatcher created a load with a blank/garbage
 * pickup date; the API used to silently DROP it (never reaching Prisma), so the
 * load saved successfully with NO pickupDate at all — invisible on the Week
 * Board's default view, which hard-filters `if (!l.pickupDate) continue`. The
 * schema is the FIRST guard: a PROVIDED-but-unparseable pickupDate must now fail
 * validation (→ 400 at the route), while an ABSENT/null one stays legal — the
 * Telegram bot and OCR ingestion paths deliberately create loads with no pickup
 * date yet (parseDateOrNull), and that must keep working.
 */
describe("loadCreateSchema.pickupDate — provided-but-garbage 400s, absent/null stays legal", () => {
  it("rejects an unparseable but non-empty pickupDate", () => {
    expect(loadCreateSchema.safeParse({ pickupDate: "not-a-date" }).success).toBe(false);
    expect(loadCreateSchema.safeParse({ pickupDate: "13/45/2026" }).success).toBe(false);
  });
  it("accepts a valid YYYY-MM-DD pickupDate", () => {
    const r = loadCreateSchema.safeParse({ pickupDate: "2026-07-10" });
    expect(r.success).toBe(true);
  });
  it("an ABSENT pickupDate stays legal (bot/OCR paths create loads with no date yet)", () => {
    expect(loadCreateSchema.safeParse({ customerName: "Acme" }).success).toBe(true);
  });
  it("a null or empty-string pickupDate stays legal (explicit clear / not-yet-known)", () => {
    expect(loadCreateSchema.safeParse({ pickupDate: null }).success).toBe(true);
    expect(loadCreateSchema.safeParse({ pickupDate: "" }).success).toBe(true);
  });
  it("loadUpdateSchema inherits the same guard on PUT", () => {
    expect(loadUpdateSchema.safeParse({ id: "l1", pickupDate: "garbage" }).success).toBe(false);
    expect(loadUpdateSchema.safeParse({ id: "l1", pickupDate: "2026-07-10" }).success).toBe(true);
    expect(loadUpdateSchema.safeParse({ id: "l1", pickupDate: null }).success).toBe(true);
    expect(loadUpdateSchema.safeParse({ id: "l1" }).success).toBe(true);
  });
});

/**
 * The manual-entry / OCR-review form schema (loadFormSchema) now REQUIRES a
 * pickup date at submit — same lost-load fix, enforced one layer earlier so the
 * dispatcher sees an inline error instead of a load silently saving without one.
 * This must hold whether the load came from a blank manual entry OR an OCR parse
 * whose extracted pickup date came back empty/garbled (the reviewer must still
 * supply one before the form will submit).
 */
describe("loadFormSchema.pickupDate — required at submit (lost-load fix)", () => {
  const base = {
    origin: "Chicago, IL",
    destination: "Dallas, TX",
    grossRate: "1000",
    driverPay: "500",
    paymentMethod: "BILL",
  };
  it("rejects a blank pickup date", () => {
    const r = loadFormSchema.safeParse({ ...base, pickupDate: "" });
    expect(r.success).toBe(false);
  });
  it("rejects a missing pickup date key entirely", () => {
    const r = loadFormSchema.safeParse({ ...base });
    expect(r.success).toBe(false);
  });
  it("accepts a non-empty pickup date", () => {
    const r = loadFormSchema.safeParse({ ...base, pickupDate: "2026-07-10" });
    expect(r.success).toBe(true);
  });
});

describe("loadFormSchema money — full-string input only", () => {
  const base = {
    origin: "Chicago, IL",
    destination: "Dallas, TX",
    pickupDate: "2026-08-12",
    grossRate: "1200",
    driverPay: "800",
    paymentMethod: "BILL",
  };

  it.each(["1200 USD / 2 cars", "12-15-2026", "1200garbage", "1,2,3"])(
    "rejects malformed form money %s instead of prefix-parsing it",
    (grossRate) => {
      expect(loadFormSchema.safeParse({ ...base, grossRate }).success).toBe(false);
    }
  );
});

/**
 * D-2026-0719-46: the client form's VIN rule demanded EXACTLY 17 chars while
 * the wire schema accepts anything ≤40 — so real rate-cons printing partial
 * VINs (auction style "CH065576") and near-miss OCR reads (16 chars) could
 * never be committed, and D-2026-0719-45's silent invalid-submit made the
 * rejection invisible. The form must be equal-or-looser than the wire for any
 * value the parse pipeline legitimately emits. Raw evidence is bounded at the
 * same 40 characters as the wire; canonical matching remains separately strict.
 */
describe("loadFormSchema VIN — raw evidence matches the wire contract (D-2026-0719-46)", () => {
  const base = {
    origin: "Lancaster, PA",
    destination: "South Heights, PA",
    grossRate: "320",
    driverPay: "256",
    pickupDate: "2026-07-19",
    paymentMethod: "BILL",
  };
  it("accepts the real 8-char partial VIN that blocked prod", () => {
    const r = loadFormSchema.safeParse({
      ...base,
      vehicles: [{ vehicleInfo: "2012 Hyundai Elantra", rawVin: "CH065576" }],
    });
    expect(r.success).toBe(true);
  });
  it("accepts a 16-char near-miss OCR read", () => {
    const r = loadFormSchema.safeParse({
      ...base,
      vehicles: [{ rawVin: "3GCPDEK3PG231702" }],
    });
    expect(r.success).toBe(true);
  });
  it("accepts an OCR over-read for review but still refuses more than 40 raw characters", () => {
    const r = loadFormSchema.safeParse({
      ...base,
      vehicles: [{ rawVin: "3GCPDKEK3PG231702X" }],
    });
    expect(r.success).toBe(true);
    expect(loadFormSchema.safeParse({
      ...base,
      vehicles: [{ rawVin: "X".repeat(41) }],
    }).success).toBe(false);
  });
  it("does not validate an obsolete hidden legacy VIN beside the visible vehicle row", () => {
    const parsed = loadFormSchema.safeParse({
      ...base,
      vin: "X".repeat(41),
      vehicles: [{ rawVin: "1HGCM82633A004352" }],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect("vin" in parsed.data).toBe(false);
  });
});

/**
 * Owner rule: Bill/COD is an EXPLICIT operator choice on every create — the
 * form seeds "" and the schema refuses it, so an untouched select surfaces via
 * the onInvalid toast instead of silently defaulting to BILL. (The WIRE schema
 * keeps paymentMethod optional — the Telegram bot omits it and the DB default
 * applies; only the human review form forces the pick.)
 */
describe("loadFormSchema.paymentMethod — explicit BILL|COD pick required", () => {
  const base = {
    origin: "Chicago, IL",
    destination: "Dallas, TX",
    grossRate: "1000",
    driverPay: "500",
    pickupDate: "2026-07-19",
  };
  it("rejects the untouched-select empty string", () => {
    expect(loadFormSchema.safeParse({ ...base, paymentMethod: "" }).success).toBe(false);
  });
  it("rejects a missing key", () => {
    expect(loadFormSchema.safeParse(base).success).toBe(false);
  });
  it("accepts BILL and COD", () => {
    expect(loadFormSchema.safeParse({ ...base, paymentMethod: "BILL" }).success).toBe(true);
    expect(loadFormSchema.safeParse({ ...base, paymentMethod: "COD" }).success).toBe(true);
  });
});
