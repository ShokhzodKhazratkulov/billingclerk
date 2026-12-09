import { describe, expect, it } from "vitest";
import { NAV, NAV_GROUPS } from "./nav";

describe("NAV", () => {
  it("exposes Compliance to the sidebar and command palette", () => {
    expect(NAV).toEqual(
      expect.arrayContaining([expect.objectContaining({ href: "/compliance", label: "Compliance" })])
    );
  });

  it("keeps the Wave B fleet surfaces in Compliance → Claims → Roadside → Accidents → Jobs order", () => {
    expect(NAV).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ href: "/claims", label: "Claims", group: "Safety" }),
        expect.objectContaining({ href: "/safety/roadside", label: "Roadside", group: "Safety" }),
        expect.objectContaining({ href: "/safety/accidents", label: "Accidents", group: "Safety" }),
      ])
    );
    const hrefs = NAV.map((item) => item.href);
    expect(hrefs.indexOf("/claims")).toBeGreaterThan(hrefs.indexOf("/compliance"));
    expect(hrefs.indexOf("/safety/roadside")).toBeGreaterThan(hrefs.indexOf("/claims"));
    expect(hrefs.indexOf("/safety/accidents")).toBeGreaterThan(hrefs.indexOf("/safety/roadside"));
    expect(hrefs.indexOf("/jobs")).toBeGreaterThan(hrefs.indexOf("/safety/accidents"));
  });

  it("places the Fleet workspace (FLT-9) between Drivers and Compliance", () => {
    expect(NAV).toEqual(
      expect.arrayContaining([expect.objectContaining({ href: "/fleet", label: "Fleet", group: "Fleet" })])
    );
    const hrefs = NAV.map((item) => item.href);
    expect(hrefs.indexOf("/fleet")).toBeGreaterThan(hrefs.indexOf("/drivers"));
    expect(hrefs.indexOf("/fleet")).toBeLessThan(hrefs.indexOf("/compliance"));
  });

  it("keeps every route in one ordered operational navigation group", () => {
    expect(new Set(NAV.map((item) => item.group))).toEqual(new Set(NAV_GROUPS.filter((group) => group !== "Account")));
    expect(
      NAV.map((item) => NAV_GROUPS.indexOf(item.group))
    ).toEqual([...NAV].map((item) => NAV_GROUPS.indexOf(item.group)).sort((a, b) => a - b));
  });
});
