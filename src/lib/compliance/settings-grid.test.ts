import { describe, expect, it } from "vitest";
import {
  categoriesForSubject,
  isInternalCategory,
} from "./catalog";
import { foldNeedsAttention, partitionSettingsGrid, type FoldAttentionRow } from "./settings-grid";

describe("partitionSettingsGrid — A3 settings-grid fold", () => {
  it("Driver: Document specs first (catalog order), Agreement + Filing folded (catalog order) — real catalog data", () => {
    const specs = categoriesForSubject("Driver");
    const { dated, folded } = partitionSettingsGrid(specs);
    expect(dated.every((s) => s.docClass === "Document")).toBe(true);
    expect(folded.every((s) => s.docClass !== "Document")).toBe(true);
    // Catalog order preserved within each half independently.
    expect(dated.map((s) => s.category)).toEqual(
      specs.filter((s) => s.docClass === "Document").map((s) => s.category)
    );
    expect(folded.map((s) => s.category)).toEqual(
      specs.filter((s) => s.docClass !== "Document").map((s) => s.category)
    );
    // The real catalog's Driver Document half (dated), read from
    // categoriesForSubject("Driver") — 7 rows, catalog order.
    expect(dated.length).toBe(7);
    expect(dated.map((s) => s.category)).toEqual([
      "CDL",
      "MedicalCard",
      "MVR",
      "ClearinghouseQuery",
      "PSP",
      "Insurance",
      "Immigration",
    ]);
    // The real catalog's Driver non-Document half (folded) — 14 rows: NRCME
    // and DrugTestPreEmployment reclassified from Document to Filing (#435,
    // DEFECT_LOG C-64 D-2026-0829-3) BEFORE the pre-existing Filing "Other",
    // then the 11 Agreement rows — all in catalog order, none re-sorted.
    expect(folded.length).toBe(14);
    expect(folded.map((s) => s.category)).toEqual([
      "NRCME",
      "DrugTestPreEmployment",
      "Other",
      "EmploymentApplication",
      "HosAgreement",
      "MvrConsent",
      "ClearinghouseConsent",
      "PspConsent",
      "CertificationOfViolations",
      "DirectDeposit",
      "W9",
      "IcAgreement",
      "DrugAlcoholPolicyAck",
      "DamageChargebackAuthorization",
    ]);
    // Driver's catalog has a Filing row (NRCME) BEFORE its Agreement rows —
    // partitioning must not sort by docClass, only filter, so NRCME still
    // leads the folded half.
    expect(folded[0].category).toBe("NRCME");
    expect(folded[0].docClass).toBe("Filing");
    // Every dated/folded row accounted for, nothing dropped or duplicated.
    expect(dated.length + folded.length).toBe(specs.length);
  });

  it("Org: Document then Filing then the trailing W9 Agreement, in catalog order", () => {
    const specs = categoriesForSubject("Org");
    expect(specs.map((spec) => spec.category)).toContain("AccidentReport");
    expect(isInternalCategory("Org", "AccidentReport")).toBe(true);
    const { dated, folded } = partitionSettingsGrid(specs);
    expect(dated.map((s) => s.category)).toEqual([
      "UCR",
      "HVUT2290",
      "MCS150",
      "IRP",
      "IFTALicense",
      "InsuranceCertificate",
    ]);
    expect(folded.map((s) => s.category)).toEqual([
      "MCCertificate",
      "BOC3",
      "ArticlesOfIncorporation",
      "Other",
      "W9",
    ]);
  });

  it("a subject with ONLY Document specs yields an empty folded half — the component then renders no disclosure", () => {
    const specs = [
      { subjectType: "Driver", category: "CDL", docClass: "Document", label: "CDL", leadDays: 60, requiresConsent: null, renewalBasis: "state CDL term" },
      { subjectType: "Driver", category: "MedicalCard", docClass: "Document", label: "Medical card", leadDays: 45, requiresConsent: null, renewalBasis: "§391.45 MEC ≤ 24 months" },
    ] as const;
    const { dated, folded } = partitionSettingsGrid(specs);
    expect(dated).toHaveLength(2);
    expect(folded).toEqual([]);
  });

  it("a subject with ONLY Agreement/Filing specs yields an empty dated half", () => {
    const specs = [
      { subjectType: "Driver", category: "W9", docClass: "Agreement", label: "W-9", leadDays: 0, requiresConsent: null },
    ] as const;
    const { dated, folded } = partitionSettingsGrid(specs);
    expect(dated).toEqual([]);
    expect(folded).toHaveLength(1);
  });
});

describe("foldNeedsAttention — the fold's auto-open rule", () => {
  const row = (overrides: Partial<FoldAttentionRow> = {}): FoldAttentionRow => ({
    key: "Driver:W9",
    invalid: false,
    hasOverride: false,
    ...overrides,
  });

  it("false when every folded row is valid with no override", () => {
    expect(foldNeedsAttention([row(), row({ key: "Driver:HosAgreement" })])).toBe(false);
  });

  it("true when ANY folded row is invalid, even if the rest are clean", () => {
    expect(foldNeedsAttention([row(), row({ key: "Driver:HosAgreement", invalid: true })])).toBe(true);
  });

  it("true when ANY folded row has an active override, even if the rest are clean", () => {
    expect(foldNeedsAttention([row(), row({ key: "Driver:HosAgreement", hasOverride: true })])).toBe(true);
  });

  it("true when a row is BOTH invalid and overridden — not double-counted, still just true", () => {
    expect(foldNeedsAttention([row({ invalid: true, hasOverride: true })])).toBe(true);
  });

  it("false for an empty row set (a subject with no folded rows at all)", () => {
    expect(foldNeedsAttention([])).toBe(false);
  });
});
