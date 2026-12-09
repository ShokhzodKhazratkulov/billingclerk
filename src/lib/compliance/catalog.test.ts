import { describe, expect, it } from "vitest";
import {
  CDL_CLASSES,
  CDL_ENDORSEMENTS,
  COMPLIANCE_CATALOG,
  COMPLIANCE_SUBJECT_TYPES,
  categoriesForSubject,
  complianceDocClass,
  complianceLabel,
  complianceSpec,
  consentCategoryFor,
  defaultLeadDays,
  isCdlClass,
  isCdlEndorsement,
  isComplianceCategory,
  isComplianceDocClass,
  isComplianceSubjectType,
  isInternalCategory,
} from "./catalog";

describe("compliance catalog — pure vocabulary", () => {
  it("every triple is unique — no (subjectType, category) is declared twice", () => {
    const keys = COMPLIANCE_CATALOG.map((spec) => `${spec.subjectType}:${spec.category}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("a category is scoped to its declared subject — W9 is real under Driver AND Org (the deliberate collision), but not Truck", () => {
    expect(isComplianceCategory("Driver", "W9")).toBe(true);
    expect(isComplianceCategory("Org", "W9")).toBe(true);
    expect(isComplianceCategory("Truck", "W9")).toBe(false);
  });

  it("Other exists under Driver, Org, Truck and Trailer, with the SAME class every time is not assumed — read from the catalog", () => {
    expect(complianceDocClass("Driver", "Other")).toBe("Filing");
    expect(complianceDocClass("Org", "Other")).toBe("Filing");
    expect(complianceDocClass("Truck", "Other")).toBe("Filing");
    expect(complianceDocClass("Trailer", "Other")).toBe("Filing");
  });

  it("W9 is a DRIVER agreement and an ORG agreement — the exact collision the triple vocabulary exists for (spec §3.2)", () => {
    expect(complianceDocClass("Org", "W9")).toBe("Agreement");
    expect(complianceDocClass("Driver", "W9")).toBe("Agreement");
  });

  it("an invalid pair is null, never a guessed default, even for a category that IS real on another subject", () => {
    expect(complianceDocClass("Org", "CDL")).toBeNull();
    expect(complianceDocClass("Trailer", "Form2290")).toBeNull();
  });

  it("categoriesForSubject('Trailer') excludes the power-unit-only categories (§3.2 asymmetry)", () => {
    const trailerCategories = categoriesForSubject("Trailer").map((spec) => spec.category);
    expect(trailerCategories).not.toContain("IrpCabCard");
    expect(trailerCategories).not.toContain("IftaDecal");
    expect(trailerCategories).not.toContain("Form2290");
  });

  it("the unit consent map is EMPTY for both Truck and Trailer — consent is a PERSON's authorization (§3.2)", () => {
    expect(categoriesForSubject("Truck").every((spec) => spec.requiresConsent === null)).toBe(true);
    expect(categoriesForSubject("Trailer").every((spec) => spec.requiresConsent === null)).toBe(true);
  });

  it("every docClass:'Document' entry has leadDays > 0 — a Document that alerts at 0 days never announces (C-52)", () => {
    for (const spec of COMPLIANCE_CATALOG) {
      if (spec.docClass !== "Document") continue;
      expect(spec.leadDays, `${spec.subjectType}:${spec.category}`).toBeGreaterThan(0);
    }
  });

  it("every docClass:'Document' entry carries a non-empty renewalBasis (DEFECT_LOG C-64 prevention (1)) — the discriminated union guarantees this at compile time; this is the runtime double-check that no entry snuck an empty/whitespace string past tsc", () => {
    for (const spec of COMPLIANCE_CATALOG) {
      if (spec.docClass !== "Document") continue;
      expect(spec.renewalBasis.trim().length, `${spec.subjectType}:${spec.category}`).toBeGreaterThan(0);
    }
  });

  it("no docClass:'Agreement'|'Filing' entry carries a renewalBasis — the field means nothing outside the required-expiry class", () => {
    for (const spec of COMPLIANCE_CATALOG) {
      if (spec.docClass === "Document") continue;
      expect("renewalBasis" in spec, `${spec.subjectType}:${spec.category}`).toBe(false);
    }
  });

  it("declares exactly one internal filing and never hides a renewing Document", () => {
    const internal = COMPLIANCE_CATALOG.filter(
      (spec) => isInternalCategory(spec.subjectType, spec.category)
    );
    expect(internal).toHaveLength(1);
    expect(internal[0]).toMatchObject({
      subjectType: "Org",
      category: "AccidentReport",
      docClass: "Filing",
      leadDays: 0,
      requiresConsent: null,
      internal: true,
    });
    expect(
      COMPLIANCE_CATALOG.filter((spec) => spec.docClass === "Document").some(
        (spec) => "internal" in spec
      )
    ).toBe(false);
  });

  it("exactly 22 Document entries (F5 fill target) and both C-64 OPEN instances are honestly marked, not a fabricated rule", () => {
    const documents = COMPLIANCE_CATALOG.filter((spec) => spec.docClass === "Document");
    expect(documents.length).toBe(22);
    const openOnes = documents.filter((spec) => spec.renewalBasis.startsWith("OPEN"));
    expect(openOnes.map((s) => `${s.subjectType}:${s.category}`).sort()).toEqual([
      "Driver:Immigration",
      "Driver:PSP",
    ]);
  });

  it("a wrong-subject pairing is never a member, even for a real category string", () => {
    expect(isComplianceCategory("Org", "CDL")).toBe(false);
    expect(isComplianceCategory("Truck", "MedicalCard")).toBe(false);
    expect(isComplianceCategory("Trailer", "W9")).toBe(false);
  });

  it("complianceDocClass returns null — never a guessed default — for an unknown pair", () => {
    expect(complianceDocClass("Driver", "Hazmat")).toBeNull();
    expect(complianceDocClass("Org", "CDL")).toBeNull();
    expect(complianceDocClass("Bogus", "CDL")).toBeNull();
  });

  it("complianceSpec/complianceLabel/defaultLeadDays agree with null for an unknown pair", () => {
    expect(complianceSpec("Driver", "Hazmat")).toBeNull();
    expect(complianceLabel("Driver", "Hazmat")).toBeNull();
    expect(defaultLeadDays("Driver", "Hazmat")).toBeNull();
  });

  it("consentCategoryFor returns exactly the three declared mappings and null otherwise", () => {
    expect(consentCategoryFor("Driver", "MVR")).toBe("MvrConsent");
    expect(consentCategoryFor("Driver", "ClearinghouseQuery")).toBe("ClearinghouseConsent");
    expect(consentCategoryFor("Driver", "PSP")).toBe("PspConsent");
    const gated = COMPLIANCE_CATALOG.filter((spec) => spec.requiresConsent !== null);
    expect(gated.map((spec) => spec.category).sort()).toEqual(
      ["ClearinghouseQuery", "MVR", "PSP"].sort()
    );
    expect(consentCategoryFor("Driver", "CDL")).toBeNull();
    expect(consentCategoryFor("Driver", "MvrConsent")).toBeNull();
  });

  it("categoriesForSubject returns only that subject's rows, in declaration order", () => {
    const org = categoriesForSubject("Org");
    expect(org.map((spec) => spec.category)).toEqual([
      "UCR",
      "HVUT2290",
      "MCS150",
      "IRP",
      "IFTALicense",
      "InsuranceCertificate",
      "MCCertificate",
      "BOC3",
      "ArticlesOfIncorporation",
      "AccidentReport",
      "Other",
      "W9",
    ]);
    expect(org.every((spec) => spec.subjectType === "Org")).toBe(true);

    const truck = categoriesForSubject("Truck");
    expect(truck.map((spec) => spec.category)).toEqual([
      "Registration",
      "AnnualInspection",
      "Insurance",
      "IrpCabCard",
      "IftaDecal",
      "Form2290",
      "Lease",
      "Title",
      "Other",
    ]);
    expect(truck.every((spec) => spec.subjectType === "Truck")).toBe(true);

    const trailer = categoriesForSubject("Trailer");
    expect(trailer.map((spec) => spec.category)).toEqual([
      "Registration",
      "AnnualInspection",
      "Insurance",
      "Lease",
      "Title",
      "Other",
    ]);
    expect(trailer.every((spec) => spec.subjectType === "Trailer")).toBe(true);
  });

  it("isComplianceSubjectType is a closed, explicit membership check", () => {
    for (const value of COMPLIANCE_SUBJECT_TYPES) expect(isComplianceSubjectType(value)).toBe(true);
    expect(isComplianceSubjectType("driver")).toBe(false);
    expect(isComplianceSubjectType("")).toBe(false);
    expect(isComplianceSubjectType(undefined)).toBe(false);
    expect(isComplianceSubjectType(123)).toBe(false);
  });

  it("isComplianceDocClass / isCdlClass / isCdlEndorsement fail closed on garbage", () => {
    expect(isComplianceDocClass("Document")).toBe(true);
    expect(isComplianceDocClass("document")).toBe(false);
    expect(isComplianceDocClass(null)).toBe(false);
    for (const value of CDL_CLASSES) expect(isCdlClass(value)).toBe(true);
    expect(isCdlClass("D")).toBe(false);
    for (const value of CDL_ENDORSEMENTS) expect(isCdlEndorsement(value)).toBe(true);
    expect(isCdlEndorsement("Z")).toBe(false);
  });

  it("every Agreement row's leadDays is 0, EXCEPT the time-boxed ones that genuinely carry an expiresOn (L1-F1/B7)", () => {
    // ClearinghouseConsent is the one Agreement whose expiresOn is real (a
    // driver's limited-query consent names the period it covers) — B7 sets
    // its leadDays to 30 so the expiring list actually alerts on it, exactly
    // the L1-F1 fix. Every OTHER Agreement still carries no expiresOn at all.
    const TIME_BOXED_AGREEMENTS = new Set(["ClearinghouseConsent"]);
    for (const spec of COMPLIANCE_CATALOG) {
      if (spec.docClass !== "Agreement") continue;
      if (TIME_BOXED_AGREEMENTS.has(spec.category)) {
        expect(spec.leadDays, spec.category).toBeGreaterThan(0);
      } else {
        expect(spec.leadDays, spec.category).toBe(0);
      }
    }
  });
});
