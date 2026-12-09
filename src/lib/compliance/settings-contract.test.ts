import { describe, expect, it } from "vitest";
import { COMPLIANCE_CATALOG, defaultLeadDays } from "./catalog";
import {
  COMPLIANCE_SETTING_KEYS,
  complianceSettingKey,
  complianceSettingsPatchSchema,
  isKnownComplianceSettingKey,
  parseComplianceSettingsRows,
  parseRawOverrides,
  resolveLeadDays,
} from "./settings-contract";

describe("compliance lead-days settings — storage boundary (FND-2)", () => {
  it("an absent org resolves every catalog triple to its own default, with no invalidKeys", () => {
    const result = parseComplianceSettingsRows([]);
    expect(result.invalidKeys).toEqual([]);
    for (const spec of COMPLIANCE_CATALOG) {
      const key = complianceSettingKey(spec.subjectType, spec.category);
      expect(result.leadDaysByKey[key], key).toBe(spec.leadDays);
    }
  });

  it("§0.4's W9 boundary: 'Driver:W9' and 'Org:W9' are DISTINCT keys — a bare category map could not represent this", () => {
    const result = parseComplianceSettingsRows([
      {
        key: COMPLIANCE_SETTING_KEYS.leadDaysByCategory,
        value: JSON.stringify({ "Driver:W9": 10, "Org:W9": 20 }),
      },
    ]);
    expect(result.leadDaysByKey["Driver:W9"]).toBe(10);
    expect(result.leadDaysByKey["Org:W9"]).toBe(20);
    expect(result.invalidKeys).toEqual([]);
  });

  it("a corrupt JSON blob yields the catalog defaults and names the STORAGE KEY in invalidKeys — never throws, never silently normalizes", () => {
    const result = parseComplianceSettingsRows([
      { key: COMPLIANCE_SETTING_KEYS.leadDaysByCategory, value: "{{" },
    ]);
    expect(result.invalidKeys).toEqual([COMPLIANCE_SETTING_KEYS.leadDaysByCategory]);
    for (const spec of COMPLIANCE_CATALOG) {
      const key = complianceSettingKey(spec.subjectType, spec.category);
      expect(result.leadDaysByKey[key], key).toBe(spec.leadDays);
    }
  });

  it("an unknown category key and an out-of-range value are each dropped and named, valid keys still resolve", () => {
    const result = parseComplianceSettingsRows([
      {
        key: COMPLIANCE_SETTING_KEYS.leadDaysByCategory,
        value: JSON.stringify({ "Org:Hazmat": 30, "Driver:CDL": 500, "Driver:MedicalCard": 10 }),
      },
    ]);
    expect([...result.invalidKeys].sort()).toEqual(["Driver:CDL", "Org:Hazmat"].sort());
    expect(result.leadDaysByKey["Driver:CDL"]).toBe(defaultLeadDays("Driver", "CDL"));
    expect(result.leadDaysByKey["Driver:MedicalCard"]).toBe(10);
  });

  it("0 is a legal override — 'never announce' is not a rejected falsy (the C-5 discipline applied to a non-money integer)", () => {
    const result = parseComplianceSettingsRows([
      { key: COMPLIANCE_SETTING_KEYS.leadDaysByCategory, value: JSON.stringify({ "Driver:CDL": 0 }) },
    ]);
    expect(result.leadDaysByKey["Driver:CDL"]).toBe(0);
    expect(result.invalidKeys).toEqual([]);
  });

  it("isKnownComplianceSettingKey is a closed, explicit membership check", () => {
    expect(isKnownComplianceSettingKey("Driver:CDL")).toBe(true);
    expect(isKnownComplianceSettingKey("Org:Hazmat")).toBe(false);
    expect(isKnownComplianceSettingKey("")).toBe(false);
  });

  it("parseRawOverrides returns ONLY the stored overrides, no catalog defaults baked in (the update-path merge invariant)", () => {
    expect(parseRawOverrides(null)).toEqual({});
    expect(parseRawOverrides(JSON.stringify({ "Driver:CDL": 10 }))).toEqual({ "Driver:CDL": 10 });
    // An unknown key or corrupt blob is dropped silently here (invalidKeys
    // reporting is parseComplianceSettingsRows's job, called on the READ
    // path) — the update path only cares about what is SAFE to keep.
    expect(parseRawOverrides("{{")).toEqual({});
    expect(parseRawOverrides(JSON.stringify({ "Org:Hazmat": 10 }))).toEqual({});
  });

  it("resolveLeadDays reads the resolved map, never re-deriving from the catalog when an override exists", () => {
    const settings = parseComplianceSettingsRows([
      { key: COMPLIANCE_SETTING_KEYS.leadDaysByCategory, value: JSON.stringify({ "Org:UCR": 10 }) },
    ]);
    expect(resolveLeadDays(settings, "Org", "UCR")).toBe(10);
    expect(resolveLeadDays(settings, "Driver", "CDL")).toBe(defaultLeadDays("Driver", "CDL"));
  });

  it("the patch schema accepts a non-empty map of known keys with in-range values, and 0 is accepted", () => {
    expect(complianceSettingsPatchSchema.safeParse({}).success).toBe(false);
    expect(complianceSettingsPatchSchema.safeParse({ "Driver:CDL": 45 }).success).toBe(true);
    expect(complianceSettingsPatchSchema.safeParse({ "Driver:CDL": 0 }).success).toBe(true);
  });

  it("the patch schema rejects an unknown category key, and an out-of-range or non-integer value", () => {
    expect(complianceSettingsPatchSchema.safeParse({ "Org:Hazmat": 30 }).success).toBe(false);
    expect(complianceSettingsPatchSchema.safeParse({ "Driver:CDL": -1 }).success).toBe(false);
    expect(complianceSettingsPatchSchema.safeParse({ "Driver:CDL": 400 }).success).toBe(false);
    expect(complianceSettingsPatchSchema.safeParse({ "Driver:CDL": 1.5 }).success).toBe(false);
  });

  it("E3/L2-F4: the patch schema accepts `null` (unset) for a known key, still rejects it for an unknown one", () => {
    expect(complianceSettingsPatchSchema.safeParse({ "Driver:CDL": null }).success).toBe(true);
    expect(complianceSettingsPatchSchema.safeParse({ "Org:Hazmat": null }).success).toBe(false);
    // A mix of a real value and an unset in the same patch is legal.
    const mixed = complianceSettingsPatchSchema.safeParse({ "Driver:CDL": 45, "Org:UCR": null });
    expect(mixed.success).toBe(true);
  });
});
