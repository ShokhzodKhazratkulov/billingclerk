/** Opt-in real-provider replay of the tester's synthetic corpus. No parser mocks. */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test, expect } from "./fixtures";
import type { ParsedDocument } from "@/lib/validation";
import { carrierRateValues, hasMissingManifest } from "@/lib/ingestion/document-review";
import { toNonnegativeCents } from "@/lib/money";

const corpus = process.env.SMOKE_RATECON_FIXTURE_DIR;
const cases = [
  { folder: "ratecon-fixtures", file: "qa-ratecon-text.pdf", amount: 145678, vins: ["1HGCM82633A004356", "1HGCM82633A004357"] },
  { folder: "ratecon-fixtures", file: "qa-ratecon-scan.pdf", amount: 145678, vins: ["1HGCM82633A004358", "1HGCM82633A004359"] },
  { folder: "extra-fixtures", file: "qa-ratecon-png.png", amount: 78912, vins: ["1HGCM82633A004401"] },
  { folder: "extra-fixtures", file: "qa-ratecon-rotated.jpg", amount: 78912, vins: ["1HGCM82633A004402"] },
  { folder: "extra-fixtures", file: "qa-ratecon-lowres.jpg", amount: 78912, vins: ["1HGCM82633A004403"] },
  { folder: "extra-fixtures", file: "qa-ratecon-conflict.pdf", amount: null, vins: ["1HGCM82633A004404"] },
  { folder: "extra-fixtures", file: "qa-ratecon-missing.pdf", amount: 78912, vins: [] },
];

for (const fixture of cases) {
  test(`real extraction and source review: ${fixture.file}`, async ({ isolatedContext }, testInfo) => {
    test.skip(!corpus, "Set SMOKE_RATECON_FIXTURE_DIR to the approved synthetic corpus; this spends provider calls.");
    test.setTimeout(300_000);
    const response = await isolatedContext.request.post("/api/upload", {
      timeout: 240_000,
      multipart: { file: {
        name: fixture.file,
        mimeType: fixture.file.endsWith(".pdf") ? "application/pdf" : fixture.file.endsWith(".png") ? "image/png" : "image/jpeg",
        buffer: await readFile(path.join(corpus!, fixture.folder, fixture.file)),
      } },
    });
    expect(response.status(), await response.text()).toBe(200);
    const result = await response.json() as { data: ParsedDocument; documentKey: string; quality: { issueCodes: string[] } };
    await testInfo.attach("synthetic-extraction", { body: JSON.stringify(result, null, 2), contentType: "application/json" });
    expect(result.documentKey).toBeTruthy();
    const data = result.data;
    if (fixture.file.includes("conflict")) {
      expect(carrierRateValues(data).sort()).toEqual([80000, 95000]);
      expect(data.grossRate).toBeNull();
      expect(result.quality.issueCodes).toContain("CONFLICTING_CARRIER_RATES");
    } else {
      expect(toNonnegativeCents(data.grossRate!)).toBe(fixture.amount);
      expect(data.paymentMethod).toBe("BILL");
      expect(data.paymentTerms).toMatch(/Net\s*30/i);
    }
    if (fixture.file.includes("missing")) {
      expect(hasMissingManifest(data)).toBe(true);
      expect(result.quality.issueCodes).toContain("MISSING_VEHICLE_MANIFEST");
      expect(data.vehicles?.every((vehicle) => !vehicle.rawVin && !vehicle.vin)).toBe(true);
    } else {
      expect(data.vehicles?.map((vehicle) => vehicle.rawVin ?? vehicle.vin)).toEqual(fixture.vins);
    }
    if (fixture.file.includes("conflict") || fixture.file.includes("missing")) {
      const refused = await isolatedContext.request.post("/api/loads", { data: {
        customerName: "Synthetic source guard", origin: "Dallas, TX", destination: "Austin, TX",
        sourceDocumentKey: result.documentKey, grossRate: 950,
      } });
      expect(refused.status(), await refused.text()).toBe(409);
      expect((await refused.json()).code).toBe("SOURCE_DOCUMENT_REVIEW_REQUIRED");
    } else {
      expect(data.specialInstructions).toMatch(/QA ONLY.*Gate QA-/i);
      expect(data.pickupDate).toBe("2026-09-14");
      expect(data.deliveryDate).toBe("2026-09-15");
    }
  });
}
