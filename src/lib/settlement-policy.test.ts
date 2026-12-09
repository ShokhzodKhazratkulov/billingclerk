import { describe, expect, it } from "vitest";
import {
  codPolicySummaryLabel,
  codProposalCents,
  parseOrgCodPolicy,
  resolveCodPolicy,
} from "./settlement-policy";

describe("settlement COD policy", () => {
  it("defaults missing/corrupt org config to off", () => {
    expect(parseOrgCodPolicy(null)).toBe("off");
    expect(parseOrgCodPolicy("garbage")).toBe("off");
  });

  it("resolves line > driver > org", () => {
    expect(resolveCodPolicy({ linePolicy: "full", driverPolicy: "companyShare", orgPolicy: "off" }))
      .toEqual({ policy: "full", source: "line" });
    expect(resolveCodPolicy({ driverPolicy: "companyShare", orgPolicy: "full" }))
      .toEqual({ policy: "companyShare", source: "driver" });
    expect(resolveCodPolicy({ orgPolicy: "off" }))
      .toEqual({ policy: "off", source: "org" });
  });

  it("proposes off=0, full=gross, companyShare=money.ts net profit", () => {
    const allocation = { allocatedGrossCents: 100_00, driverPayCents: 73_00 };
    expect(codProposalCents("off", allocation)).toBe(0);
    expect(codProposalCents("full", allocation)).toBe(100_00);
    expect(codProposalCents("companyShare", allocation)).toBe(27_00);
  });

  it("rejects corrupt allocations instead of guessing", () => {
    expect(() => codProposalCents("full", { allocatedGrossCents: 100_00, driverPayCents: 101_00 }))
      .toThrow(/cannot exceed gross/i);
    expect(() => codProposalCents("full", { allocatedGrossCents: 100.5, driverPayCents: 10 }))
      .toThrow(/integer cents/i);
  });

  it("prints a single policy or an explicit mixed label", () => {
    expect(codPolicySummaryLabel([])).toBe("Off");
    expect(codPolicySummaryLabel(["full", "full"])).toBe("Full recovery");
    expect(codPolicySummaryLabel(["full", "companyShare"])).toBe("Mixed per-load policies");
  });
});
