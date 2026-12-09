import { describe, expect, it } from "vitest";
import { PTI_SETTING_KEYS, parsePtiSettingsRows, ptiSettingsPatchSchema } from "./pti-settings-contract";

const key = PTI_SETTING_KEYS.requireDefectPhoto;

describe("PTI photo policy storage boundary", () => {
  it("requires defect photos for an organization without a saved policy", () => {
    expect(parsePtiSettingsRows([])).toMatchObject({ requireDefectPhoto: true, invalidKeys: [] });
  });

  it.each([
    ["true", true],
    ["false", false],
  ])("accepts the literal %s", (value, expected) => {
    expect(parsePtiSettingsRows([{ key, value }])).toMatchObject({
      requireDefectPhoto: expected, invalidKeys: [],
    });
  });

  it.each(["", "FALSE", "0", "no", " false", "null", "undefined"])(
    "keeps corrupt value %s restrictive and names its key",
    (value) => {
      expect(parsePtiSettingsRows([{ key, value }])).toMatchObject({
        requireDefectPhoto: true, invalidKeys: [key],
      });
    },
  );

  it("does not let an unrelated setting disable photos", () => {
    expect(parsePtiSettingsRows([{ key: "other.requireDefectPhoto", value: "false" }]))
      .toMatchObject({ requireDefectPhoto: true, invalidKeys: [] });
  });

  it.each([{}, { requireDefectPhoto: "false" }, { requireDefectPhoto: 0 },
    { requireDefectPhoto: false, orgId: "other-org" }])("rejects an invalid patch %j", (patch) => {
    expect(ptiSettingsPatchSchema.safeParse(patch).success).toBe(false);
  });

  it("accepts explicit boolean changes in either direction", () => {
    expect(ptiSettingsPatchSchema.parse({ requireDefectPhoto: false })).toMatchObject({ requireDefectPhoto: false });
    expect(ptiSettingsPatchSchema.parse({ requireDefectPhoto: true })).toMatchObject({ requireDefectPhoto: true });
  });
});
