import { describe, it, expect, vi } from "vitest";
import { createFormControl } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  defaultsFrom,
  invalidFieldLabels,
  normalizePaymentTermsValue,
  paymentTermsSelectValue,
  paymentTermsValueAfterSelection,
  PAYMENT_TERMS_OTHER,
  PAYMENT_TERMS_PRESETS,
} from "@/lib/load-review-form-defaults";
import {
  loadFormSchema,
  type LoadFormInput,
  type LoadFormValues,
  type ParsedDocument,
} from "@/lib/validation";
import { toDayStringInTimeZone } from "@/lib/date-utils";

/**
 * GOLDEN CONTRACT (D-2026-0719-45/-46): anything the parse pipeline legitimately
 * emits must be COMMITTABLE through the review form once the operator supplies
 * the explicitly-manual field (paymentMethod). The 2026-07-19 outage was exactly
 * this contract breaking silently: real parses (partial VIN, null dates) seeded
 * a form that could never pass its own schema, and the missing onInvalid handler
 * hid the refusal. These fixtures are REAL prod parses from that day.
 */
describe("parser output → defaultsFrom → loadFormSchema (golden commit contract)", () => {
  // IngestionLog cmrs7yq2p — Magic Motors: partial auction VIN, NO dates parsed.
  const magicMotors = {
    schemaVersion: 2,
    loadNumber: "22449357",
    customerName: "Magic Motors",
    origin: "Lancaster, PA",
    destination: "South Heights, PA",
    vehicleInfo: "2012 Hyundai Elantra",
    vin: "CH065576",
    vehicles: [{ vehicleInfo: "2012 Hyundai Elantra", vin: "CH065576" }],
    vehicleCount: 1,
    declaredVehicleCount: 1,
    grossRate: 320,
    driverPay: 256,
    pickupDate: null,
    deliveryDate: null,
  } as unknown as ParsedDocument;

  // IngestionLog cmrs3n9om — Silverado with a 16-char OCR near-miss VIN.
  const ocrNearMiss = {
    schemaVersion: 2,
    loadNumber: "1062361252",
    customerName: "Ready Logistics",
    origin: "Catskill, NY",
    destination: "Manheim, PA",
    vehicles: [{ vehicleInfo: "2023 CHEVROLET SILVERADO 1500", vin: "3GCPDEK3PG231702" }],
    grossRate: 500,
    driverPay: 400,
    pickupDate: "2026-07-17",
    deliveryDate: "2026-07-21",
  } as unknown as ParsedDocument;

  it("Magic Motors (partial VIN, no dates) commits after payment and pickup review", () => {
    const seeded = defaultsFrom(magicMotors, undefined);
    expect(seeded.pickupDate).toBe("");
    const r = loadFormSchema.safeParse({
      ...seeded,
      paymentMethod: "BILL",
      pickupDate: "2026-08-12",
    });
    expect(r.success).toBe(true);
  });

  it("16-char OCR near-miss VIN commits", () => {
    const seeded = defaultsFrom(ocrNearMiss, undefined);
    const r = loadFormSchema.safeParse({ ...seeded, paymentMethod: "COD" });
    expect(r.success).toBe(true);
  });

  it("blank manual entry commits with just route+money+method (dates auto-seeded)", () => {
    const seeded = defaultsFrom(null, undefined);
    const r = loadFormSchema.safeParse({
      ...seeded,
      origin: "Chicago, IL",
      destination: "Dallas, TX",
      grossRate: "1000",
      driverPay: "500",
      paymentMethod: "BILL",
    });
    expect(r.success).toBe(true);
  });
});

describe("defaultsFrom date seeding (pickup defaults; actual delivery never fabricated)", () => {
  const today = toDayStringInTimeZone(new Date(), "America/New_York");

  it("no parsed dates → pickup seeds today and actual delivery stays blank", () => {
    const seeded = defaultsFrom(null, undefined);
    expect(seeded.pickupDate).toBe(today);
    expect(seeded.deliveryDate).toBe("");
  });

  it("parsed pickup only never fabricates an actual delivery date", () => {
    const seeded = defaultsFrom(
      { schemaVersion: 2, pickupDate: "2026-07-17", deliveryDate: null } as unknown as ParsedDocument,
      undefined
    );
    expect(seeded.pickupDate).toBe("2026-07-17");
    expect(seeded.deliveryDate).toBe("");
  });

  it("an unreadable parsed pickup stays blank instead of silently becoming today", () => {
    const seeded = defaultsFrom(
      { schemaVersion: 2, pickupDate: null } as unknown as ParsedDocument,
      undefined,
      { now: new Date("2026-08-13T00:30:00.000Z"), timeZone: "America/New_York" }
    );
    expect(seeded.pickupDate).toBe("");
  });

  it("a clicked Week cell remains explicit pickup intent when the parser has no date", () => {
    const seeded = defaultsFrom(
      { schemaVersion: 2, pickupDate: null } as unknown as ParsedDocument,
      { pickupDate: "2026-08-12" }
    );
    expect(seeded.pickupDate).toBe("2026-08-12");
  });

  it("parsed values always win over defaults", () => {
    const seeded = defaultsFrom(
      { schemaVersion: 2, pickupDate: "2026-07-17", deliveryDate: "2026-07-21" } as unknown as ParsedDocument,
      undefined
    );
    expect(seeded.deliveryDate).toBe("2026-07-21");
  });

  it("prefills a printed payment method, leaving manual and ordinary Net terms unselected", () => {
    expect(defaultsFrom(magicSeed(), undefined).paymentMethod).toBe("COD");
    expect(defaultsFrom({ paymentTerms: "Net 30" }, undefined).paymentMethod).toBe("");
    expect(defaultsFrom(null, undefined).paymentMethod).toBe("");
  });

  it("missing parsed dates seed from the New York local business day, not UTC", () => {
    const nyEveningBeforeDstStart = new Date("2026-03-08T04:30:00.000Z");
    const seeded = defaultsFrom(null, undefined, {
      now: nyEveningBeforeDstStart,
      timeZone: "America/New_York",
    });
    expect(seeded.pickupDate).toBe("2026-03-07");
    expect(seeded.deliveryDate).toBe("");
  });

  it("missing parsed dates use the same local-day rule across DST end", () => {
    const nyEveningBeforeDstEnd = new Date("2026-11-01T03:30:00.000Z");
    const seeded = defaultsFrom(null, undefined, {
      now: nyEveningBeforeDstEnd,
      timeZone: "America/New_York",
    });
    expect(seeded.pickupDate).toBe("2026-10-31");
    expect(seeded.deliveryDate).toBe("");
  });

  function magicSeed(): ParsedDocument {
    return { schemaVersion: 2, paymentTerms: "COD" } as unknown as ParsedDocument;
  }
});

describe("defaultsFrom vehicle goldens", () => {
  it("preserves two parsed vehicles through form defaults and validation", () => {
    const seeded = defaultsFrom({
      schemaVersion: 2,
      customerName: "Acme",
      origin: "Dallas, TX",
      destination: "Phoenix, AZ",
      vehicleCount: 1,
      declaredVehicleCount: 2,
      vehicles: [
        { vehicleInfo: "2024 Toyota Camry", vin: "1HGCM82633A004352" },
        { vehicleInfo: "2025 Ford F-150", vin: "1FTFW1E50PFA00002" },
      ],
      grossRate: 1200,
      driverPay: 800,
    } as ParsedDocument, undefined);
    expect(seeded.vehicles!.map((vehicle) => vehicle.rawVin)).toEqual([
      "1HGCM82633A004352",
      "1FTFW1E50PFA00002",
    ]);
    expect(loadFormSchema.safeParse({
      ...seeded,
      paymentMethod: "BILL",
      pickupDate: "2026-08-12",
    }).success).toBe(true);
  });

  it("pads to a declared three-vehicle count without cloning parsed facts", () => {
    const seeded = defaultsFrom({
      schemaVersion: 2,
      customerName: "Acme",
      origin: "Dallas, TX",
      destination: "Phoenix, AZ",
      declaredVehicleCount: 3,
      vehicles: [
        { vehicleInfo: "2024 Toyota Camry", vin: "1HGCM82633A004352" },
        { vehicleInfo: "2025 Ford F-150", vin: "1FTFW1E50PFA00002" },
      ],
      grossRate: 1200,
      driverPay: 800,
    } as ParsedDocument, undefined);
    expect(seeded.vehicles!).toHaveLength(3);
    expect(seeded.vehicles![2]).toMatchObject({ vehicleInfo: "", rawVin: "" });
  });

  it("normalizes a live-shaped 17-character VIN with an embedded PDF space and has no hidden VIN twin", () => {
    const canonical = "1HGCM82633A004352";
    const seeded = defaultsFrom({
      schemaVersion: 2,
      origin: "Dallas, TX",
      destination: "Phoenix, AZ",
      vin: "1HGCM82633A 004352",
      vehicles: [{ vin: "1HGCM82633A 004352" }],
      grossRate: 1000,
      driverPay: 700,
    } as ParsedDocument, undefined);

    expect(seeded.vehicles?.[0].rawVin).toBe(canonical);
    expect("vin" in seeded).toBe(false);
    expect(loadFormSchema.safeParse({
      ...seeded,
      paymentMethod: "BILL",
      pickupDate: "2026-08-12",
    }).success).toBe(true);
  });

  it("React Hook Form submits after the operator corrects the visible VIN row", async () => {
    const canonical = "1HGCM82633A004352";
    const seeded = defaultsFrom({
      schemaVersion: 2,
      customerName: "Acme",
      origin: "Dallas, TX",
      destination: "Phoenix, AZ",
      vin: "1HGCM82633A 004352",
      vehicles: [{ vin: "1HGCM82633A 004352" }],
      grossRate: 1000,
      driverPay: 700,
    } as ParsedDocument, undefined);
    const form = createFormControl<LoadFormInput, unknown, LoadFormValues>({
      resolver: zodResolver(loadFormSchema),
      defaultValues: { ...seeded, paymentMethod: "BILL" },
    });
    const onValid = vi.fn();
    const onInvalid = vi.fn();

    form.register("vehicles.0.rawVin");
    form.setValue("vehicles.0.rawVin", canonical);
    form.setValue("pickupDate", "2026-08-12");
    await form.handleSubmit(onValid, onInvalid)();

    expect(onInvalid).not.toHaveBeenCalled();
    expect(onValid).toHaveBeenCalledWith(
      expect.objectContaining({
        vehicles: [expect.objectContaining({ rawVin: canonical })],
      }),
      undefined
    );
    expect(onValid.mock.calls[0]?.[0]).not.toHaveProperty("vin");
  });
});

describe("invalidFieldLabels — the onInvalid toast's field naming", () => {
  it("flattens nested vehicle errors with a 1-based index", () => {
    const labels = invalidFieldLabels({
      pickupDate: { type: "too_small", message: "Pickup date is required" },
      vehicles: [undefined, { rawVin: { type: "custom", message: "too long" } }],
    } as never);
    expect(labels).toContain("Pickup date");
    expect(labels).toContain("Vehicle 2 VIN");
  });
});

describe("paymentTermsSelectValue — dropdown escape hatch", () => {
  it("exposes the complete canonical carrier vocabulary in operating order", () => {
    expect(PAYMENT_TERMS_PRESETS).toEqual([
      "Immediately",
      "2 business days (Quick Pay)",
      "5 business days",
      "7 business days",
      "10 business days",
      "15 business days",
      "20 business days",
      "30 business days",
      "45 business days",
      "60 business days",
      "Net 7",
      "Net 10",
      "Net 15",
      "Net 30",
      "Net 45",
      "Net 60",
      "Net 90",
    ]);
  });

  it("preset value selects itself", () => {
    expect(paymentTermsSelectValue("Net 30")).toBe("Net 30");
  });

  it("parsed/custom value falls to Other… while blank stays unselected", () => {
    expect(paymentTermsSelectValue("ACH 21")).toBe(PAYMENT_TERMS_OTHER);
    expect(paymentTermsSelectValue("")).toBeUndefined();
    expect(paymentTermsSelectValue("   ")).toBeUndefined();
  });

  it("preserves custom source text at submit and rejects the UI sentinel", () => {
    expect(normalizePaymentTermsValue("  ACH 21  ")).toBe("ACH 21");
    expect(normalizePaymentTermsValue("Net 90")).toBe("Net 90");
    expect(normalizePaymentTermsValue(PAYMENT_TERMS_OTHER)).toBe("");
  });

  it("keeps parsed/custom text when Other… is re-selected", () => {
    expect(paymentTermsValueAfterSelection("ACH 21", PAYMENT_TERMS_OTHER)).toBe("ACH 21");
    expect(paymentTermsValueAfterSelection("Net 30", PAYMENT_TERMS_OTHER)).toBe("");
    expect(paymentTermsValueAfterSelection("ACH 21", "Net 90")).toBe("Net 90");
  });
});
