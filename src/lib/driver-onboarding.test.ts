import { describe, expect, it } from "vitest";
import { complianceSpec } from "@/lib/compliance/catalog";
import { complianceDocCreateSchema } from "@/lib/compliance-validation";
import { recurringDeductionCreateSchema } from "@/lib/validation-deductions";
import { EMPTY_DEDUCTION_DRAFT, EMPTY_DQ_ROW, deductionInput, dqOnboardingSpecs, dqRowInput, onboardingSummaryLines } from "./driver-onboarding";

const spec = (category: string) => complianceSpec("Driver", category)!;

describe("driver onboarding — DQ file rows", () => {
  it("commits agreements before filings before documents, covering the whole Driver catalog once", () => {
    const specs = dqOnboardingSpecs();
    const classes = specs.map((s) => s.docClass);
    const firstFiling = classes.indexOf("Filing");
    const firstDocument = classes.indexOf("Document");
    expect(classes.lastIndexOf("Agreement")).toBeLessThan(firstFiling);
    expect(classes.lastIndexOf("Filing")).toBeLessThan(firstDocument);
    expect(new Set(specs.map((s) => s.category)).size).toBe(specs.length);
    // every consent lands before the document that needs it
    for (const s of specs.filter((x) => x.requiresConsent)) {
      expect(specs.findIndex((x) => x.category === s.requiresConsent)).toBeLessThan(specs.findIndex((x) => x.category === s.category));
    }
  });
  it("a Document needs an expiry, an Agreement a signed date, and every accepted row passes the route's own schema", () => {
    expect(dqRowInput(spec("CDL"), { ...EMPTY_DQ_ROW, include: true, issuedOn: "2026-01-10" })).toEqual({ ok: false, message: "CDL needs an expiry date." });
    expect(dqRowInput(spec("MvrConsent"), { ...EMPTY_DQ_ROW, include: true })).toEqual({ ok: false, message: "MVR consent needs the date it was signed." });
    expect(dqRowInput(spec("CDL"), { ...EMPTY_DQ_ROW, issuedOn: "2026-13-01", expiresOn: "2030-01-01" })).toMatchObject({ ok: false });
    expect(dqRowInput(spec("CDL"), { ...EMPTY_DQ_ROW, issuedOn: "2030-01-01", expiresOn: "2026-01-01" })).toEqual({ ok: false, message: "CDL cannot expire before it was issued." });
    const rows = [
      dqRowInput(spec("CDL"), { ...EMPTY_DQ_ROW, issuedOn: "2026-01-10", expiresOn: "2030-01-10", documentNumber: " TX1234 " }),
      dqRowInput(spec("MvrConsent"), { ...EMPTY_DQ_ROW, signedOn: "2026-09-01" }),
      dqRowInput(spec("DrugTestPreEmployment"), { ...EMPTY_DQ_ROW, issuedOn: "2026-09-02" }),
      dqRowInput(spec("Other"), EMPTY_DQ_ROW),
    ];
    for (const row of rows) {
      expect(row.ok).toBe(true);
      if (!row.ok) continue;
      expect(complianceDocCreateSchema.safeParse({ subjectType: "Driver", driverId: "d1", category: row.category, ...row.fields }).success, row.category).toBe(true);
    }
    expect(rows[0]).toMatchObject({ ok: true, fields: { documentNumber: "TX1234", expiresOn: "2030-01-10", signedOn: null } });
  });
});

describe("driver onboarding — recurring deduction rows", () => {
  it("dollars become integer cents once; garbage is refused, never 0", () => {
    const ok = deductionInput({ description: " Occ-acc insurance ", category: "Insurance", flat: "125.50", perMile: "" });
    expect(ok).toEqual({ ok: true, input: { description: "Occ-acc insurance", category: "Insurance", flatCents: 12550, perMileCents: 0 } });
    if (ok.ok) expect(recurringDeductionCreateSchema.safeParse({ driverId: "d1", ...ok.input }).success).toBe(true);
    expect(deductionInput({ ...EMPTY_DEDUCTION_DRAFT, description: "ELD", flat: "12abc" })).toMatchObject({ ok: false, message: expect.stringMatching(/dollar amount/) });
    expect(deductionInput({ ...EMPTY_DEDUCTION_DRAFT, description: "ELD" })).toEqual({ ok: false, message: "Enter a flat amount or a per-mile rate." });
    expect(deductionInput({ ...EMPTY_DEDUCTION_DRAFT, flat: "10" })).toMatchObject({ ok: false });
    expect(deductionInput({ ...EMPTY_DEDUCTION_DRAFT, description: "Parking", category: "Bogus", perMile: "0.02" })).toEqual({ ok: true, input: { description: "Parking", category: null, flatCents: 0, perMileCents: 2 } });
    expect(deductionInput({ ...EMPTY_DEDUCTION_DRAFT, description: "x", flat: "-5" })).toMatchObject({ ok: false });
  });
});

describe("driver onboarding — summary", () => {
  it("says what was and was not set up, in words the office can act on", () => {
    const lines = onboardingSummaryLines({ driverName: "Jane", policySaved: false, deductions: 2, documents: 0, documentFailures: 1 });
    expect(lines[0]).toBe("Jane is on the roster.");
    expect(lines[1]).toMatch(/No Trip pay policy yet/);
    expect(lines[2]).toBe("2 recurring deductions will apply on every settlement.");
    expect(lines[3]).toMatch(/No DQ documents recorded yet/);
    expect(lines[4]).toBe("1 document was refused — see the DQ step or the profile.");
  });
});
