import { describe, expect, it } from "vitest";
import {
  isStrongParsedDocument,
  normalizeParsedDocumentForReview,
  parsedDocumentQuality,
  parsedVehicleDetailCount,
  parsedVehicleExpectedCount,
} from "@/lib/ingestion/parsed-document-normalization";
import type { ParsedDocument } from "@/lib/validation";
import { parsedDocumentSchema } from "@/lib/validation";

const CORE_RATE_CON = {
  schemaVersion: 2 as const,
  loadNumber: "L-100",
  customerName: "Acme",
  origin: "Dallas, TX",
  destination: "Phoenix, AZ",
  declaredVehicleCount: 1,
  vehicles: [{ vehicleInfo: "2024 Toyota Camry", vin: "1HGCM82633A004352" }],
};

describe("normalizeParsedDocumentForReview — money", () => {
  it.each(["1200 USD / 2 cars", "12-15-2026", "1200garbage"])(
    "nulls malformed gross money without discarding other facts: %s",
    (grossRate) => {
      const out = normalizeParsedDocumentForReview({
        ...CORE_RATE_CON,
        grossRate,
      } as ParsedDocument);
      expect(out.grossRate).toBeNull();
      expect(out.customerName).toBe("Acme");
      expect(out.origin).toBe("Dallas, TX");
      expect(parsedDocumentQuality(out)?.issueCodes).toContain("INVALID_MONEY");
      expect(parsedDocumentQuality(out)?.status).toBe("needs_review");
    }
  );
});

describe("parsedDocumentSchema — model data minimization", () => {
  it("strips unknown root and nested vehicle keys", () => {
    const parsed = parsedDocumentSchema.parse({
      ...CORE_RATE_CON,
      promptInjectedSecret: "do not persist",
      vehicles: [{
        vehicleInfo: "2024 Toyota Camry",
        vin: "1HGCM82633A004352",
        hiddenInstruction: "do not persist",
      }],
    });
    expect(parsed).not.toHaveProperty("promptInjectedSecret");
    expect(parsed.vehicles?.[0]).not.toHaveProperty("hiddenInstruction");
  });
});

describe("normalizeParsedDocumentForReview — dates", () => {
  it("keeps strict ISO date-days, including DST boundary days", () => {
    const out = normalizeParsedDocumentForReview({
      ...CORE_RATE_CON,
      pickupDate: "2026-03-08",
      deliveryDate: "2026-11-01",
      promisedDeliveryDate: "2026-02-28",
    } as ParsedDocument);
    expect(out).toMatchObject({
      pickupDate: "2026-03-08",
      deliveryDate: "2026-11-01",
      promisedDeliveryDate: "2026-02-28",
    });
    expect(out.needsReview).not.toBe(true);
  });

  it("drops prose, timestamps, and impossible calendar dates instead of guessing", () => {
    const out = normalizeParsedDocumentForReview({
      ...CORE_RATE_CON,
      pickupDate: "tomorrow morning",
      deliveryDate: "2026-03-08T00:00:00.000Z",
      promisedDeliveryDate: "2026-02-30",
    } as ParsedDocument);
    expect(out.pickupDate).toBeNull();
    expect(out.deliveryDate).toBeNull();
    expect(out.promisedDeliveryDate).toBeNull();
    expect(out.needsReview).toBe(true);
  });
});

describe("normalizeParsedDocumentForReview — city/state vs full-address boundary", () => {
  it("splits a full address from the City/State field without inventing anything", () => {
    const out = normalizeParsedDocumentForReview({
      ...CORE_RATE_CON,
      origin: "123 Main St, Dallas, TX 75201",
      destination: "  Phoenix   AZ ",
    } as ParsedDocument);
    expect(out.origin).toBe("Dallas, TX");
    expect(out.originAddress).toBe("123 Main St, Dallas, TX 75201");
    expect(out.destination).toBe("Phoenix, AZ");
    expect(out.needsReview).not.toBe(true);
  });

  it("normalizes city/state/zip without a comma", () => {
    const out = normalizeParsedDocumentForReview({
      ...CORE_RATE_CON,
      origin: "Phoenix AZ 85001",
    } as ParsedDocument);
    expect(out.origin).toBe("Phoenix, AZ");
    expect(out.originAddress).toBeNull();
    expect(out.needsReview).not.toBe(true);
  });

  it("splits a partial-comma full address with city state zip in one segment", () => {
    const out = normalizeParsedDocumentForReview({
      ...CORE_RATE_CON,
      origin: "123 Main St, Dallas TX 75201",
    } as ParsedDocument);
    expect(out.origin).toBe("Dallas, TX");
    expect(out.originAddress).toBe("123 Main St, Dallas TX 75201");
    expect(out.needsReview).not.toBe(true);
  });

  it("splits a no-comma full address with a trailing city state zip", () => {
    const out = normalizeParsedDocumentForReview({
      ...CORE_RATE_CON,
      origin: "123 Main St Dallas TX 75201",
    } as ParsedDocument);
    expect(out.origin).toBe("Dallas, TX");
    expect(out.originAddress).toBe("123 Main St Dallas TX 75201");
    expect(out.needsReview).not.toBe(true);
  });

  it("moves a city/state accidentally placed in the full-address field", () => {
    const out = normalizeParsedDocumentForReview({
      ...CORE_RATE_CON,
      origin: null,
      originAddress: "Manheim, PA",
    } as ParsedDocument);
    expect(out.origin).toBe("Manheim, PA");
    expect(out.originAddress).toBeNull();
    expect(out.needsReview).not.toBe(true);
  });

  it("preserves a full street address when OCR swaps the city and address fields", () => {
    const out = normalizeParsedDocumentForReview({
      ...CORE_RATE_CON,
      origin: "123 Main St, Dallas, TX",
      originAddress: "Dallas, TX",
      destination: "Phoenix, AZ",
      destinationAddress: "400 Auction Rd, Phoenix, AZ",
    } as ParsedDocument);
    expect(out).toMatchObject({
      origin: "Dallas, TX",
      originAddress: "123 Main St, Dallas, TX",
      destination: "Phoenix, AZ",
      destinationAddress: "400 Auction Rd, Phoenix, AZ",
    });
    expect(out.needsReview).not.toBe(true);
  });

  it("preserves street-only address fields beside valid city/state fields", () => {
    const out = normalizeParsedDocumentForReview({
      ...CORE_RATE_CON,
      origin: "Dallas, TX",
      originAddress: "123 Main St",
      destination: "Phoenix, AZ",
      destinationAddress: "400 Auction Rd",
    } as ParsedDocument);
    expect(out).toMatchObject({
      origin: "Dallas, TX",
      originAddress: "123 Main St",
      destination: "Phoenix, AZ",
      destinationAddress: "400 Auction Rd",
    });
    expect(out.needsReview).not.toBe(true);
  });

  it("flags arbitrary location prose for human review instead of treating it as a place", () => {
    const out = normalizeParsedDocumentForReview({
      ...CORE_RATE_CON,
      origin: "pickup at the north gate",
      destination: "auction lane",
    } as ParsedDocument);
    expect(out.origin).toBeNull();
    expect(out.originAddress).toBe("pickup at the north gate");
    expect(out.destination).toBeNull();
    expect(out.destinationAddress).toBe("auction lane");
    expect(out.needsReview).toBe(true);
  });
});

describe("parsedVehicleDetailCount", () => {
  it("counts only parsed vehicle rows with actual detail", () => {
    expect(parsedVehicleDetailCount({
      vehicles: [
        { vehicleInfo: "2024 Toyota Camry", vin: "1HGCM82633A004352" },
        { rawVin: "1FTFW1E50PFA00002" },
        { vehicleInfo: "", rawVin: "" },
      ],
    })).toBe(2);
  });

  it("uses a declared unit count when OCR could identify only one vehicle", () => {
    expect(parsedVehicleExpectedCount({
      declaredVehicleCount: 2,
      vehicles: [{ vehicleInfo: "2024 Toyota Camry" }],
    })).toBe(2);
  });

  it("preserves an unreadable listed row as positive evidence of another vehicle", () => {
    expect(parsedVehicleExpectedCount({
      vehicles: [
        { vehicleInfo: "2024 Toyota Camry" },
        { vehicleInfo: null, vin: null },
      ],
    })).toBe(2);
  });
});

describe("parse quality and VIN normalization", () => {
  it("normalizes known PDF separators in every VIN alias before quality checks", () => {
    const out = normalizeParsedDocumentForReview({
      ...CORE_RATE_CON,
      grossRate: 1200,
      vin: "1HG CM82633A004352 ",
      vehicles: [{ vehicleInfo: "2024 Toyota Camry", vin: "1HG.CM82633A004352" }],
    } as ParsedDocument);
    expect(out.vin).toBe("1HGCM82633A004352");
    expect(out.vehicles?.[0]?.vin).toBe("1HGCM82633A004352");
    expect(parsedDocumentQuality(out)?.issueCodes).not.toContain("INVALID_VIN_FORMAT");
    expect(isStrongParsedDocument(out)).toBe(true);
  });

  it("flags declared multi-vehicle output when one parsed row is missing", () => {
    const out = normalizeParsedDocumentForReview({
      ...CORE_RATE_CON,
      declaredVehicleCount: 2,
      vehicleCount: 2,
      vehicles: [{ vehicleInfo: "2024 Toyota Camry", vin: "1HGCM82633A004352" }],
    } as ParsedDocument);
    expect(out.needsReview).toBe(true);
    expect(parsedDocumentQuality(out)?.issueCodes).toContain("VEHICLE_COUNT_MISMATCH");
    expect(isStrongParsedDocument(out)).toBe(false);
  });

  it("flags a blank second vehicle row even when the model omitted its declared count", () => {
    const out = normalizeParsedDocumentForReview({
      ...CORE_RATE_CON,
      declaredVehicleCount: undefined,
      vehicles: [
        { vehicleInfo: "2024 Toyota Camry", vin: "1HGCM82633A004352" },
        { vehicleInfo: null, vin: null },
      ],
    } as ParsedDocument);
    expect(parsedDocumentQuality(out)?.issueCodes).toContain("VEHICLE_COUNT_MISMATCH");
    expect(out.needsReview).toBe(true);
  });

  it("does not require optional rate, dates, or street addresses when core rate-con semantics are complete", () => {
    const out = normalizeParsedDocumentForReview(CORE_RATE_CON as ParsedDocument);
    expect(out.needsReview).not.toBe(true);
    expect(parsedDocumentQuality(out)).toMatchObject({ status: "ready", issueCodes: [] });
  });

  it("emits only bounded issue metadata, never extracted field values or model identity", () => {
    const out = normalizeParsedDocumentForReview({
      schemaVersion: 2,
      customerName: "PRIVATE BROKER NAME",
      vin: "PRIVATE VIN TEXT",
    } as ParsedDocument);
    const qualityJson = JSON.stringify(parsedDocumentQuality(out));
    expect(qualityJson).not.toContain("PRIVATE BROKER NAME");
    expect(qualityJson).not.toContain("PRIVATE VIN TEXT");
    expect(qualityJson.toLowerCase()).not.toContain("model");
  });
});
