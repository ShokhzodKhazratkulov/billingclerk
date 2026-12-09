import { describe, expect, it } from "vitest";
import { projectPtiTemplate, PTI_TEMPLATE_SELECT } from "./pti-projection";

describe("projectPtiTemplate", () => {
  it("preserves the required template name in the mobile wire contract", () => {
    const template = projectPtiTemplate({
      id: "template-1",
      equipmentType: "CarHaulTruck",
      name: "Car Hauler Pre/Post-Trip",
      version: 1,
      contentVersion: 2,
      sections: [],
    });

    expect(PTI_TEMPLATE_SELECT.name).toBe(true);
    expect(PTI_TEMPLATE_SELECT.contentVersion).toBe(true);
    expect(template).toEqual({
      id: "template-1",
      equipmentType: "CarHaulTruck",
      name: "Car Hauler Pre/Post-Trip",
      version: 1,
      contentVersion: 2,
      sections: [],
    });
  });

  // A row written before the contentVersion column existed carries generation
  // 1 — which is exactly the content it holds, and exactly what makes
  // ensureActivePtiTemplate reseed it.
  it("defaults a row with no contentVersion to generation 1", () => {
    const template = projectPtiTemplate({
      id: "template-0",
      equipmentType: "CarHaulTruck",
      name: "Car Hauler Pre/Post-Trip",
      version: 1,
      sections: [],
    });
    expect(template.contentVersion).toBe(1);
  });
});
