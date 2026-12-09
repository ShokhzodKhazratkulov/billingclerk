import { describe, expect, it } from "vitest";
import { deriveDaStatus, type DaStatusTestInput } from "./status";

const t = (p: Partial<DaStatusTestInput> & Pick<DaStatusTestInput, "testType" | "result" | "orderedOn">): DaStatusTestInput => ({ resultOn: p.result === "Pending" ? null : p.orderedOn, voidedAt: null, ...p });
const member = { enrolledOn: "2026-01-01", consortiumName: "DISA" };

describe("deriveDaStatus — a display verdict with explicit reasons", () => {
  it("cleared: enrolled, negative pre-employment, current clearinghouse, nothing pending", () => {
    const s = deriveDaStatus({ membership: member, tests: [t({ testType: "PreEmployment", result: "Negative", orderedOn: "2026-01-02" }), t({ testType: "Random", result: "NegativeDilute", orderedOn: "2026-05-01" })], preEmploymentFilingOnFile: false, clearinghouse: "current" });
    expect(s).toMatchObject({ verdict: "cleared", enrolled: true, consortiumName: "DISA", preEmployment: "on-file", lastRandomOn: "2026-05-01", lastTestOn: "2026-05-01", pending: 0, openViolation: false, reasons: [] });
  });
  it("attention: not enrolled, pre-employment missing, clearinghouse lapsed, a pending result — each named", () => {
    const s = deriveDaStatus({ membership: null, tests: [t({ testType: "Random", result: "Pending", orderedOn: "2026-06-01" })], preEmploymentFilingOnFile: false, clearinghouse: "expired" });
    expect(s.verdict).toBe("attention");
    expect(s.reasons).toEqual(["Not enrolled in a random testing pool", "No negative pre-employment test on record", "1 result pending", "Annual Clearinghouse query lapsed"]);
  });
  it("the compliance filing slot satisfies pre-employment without a test row", () => {
    expect(deriveDaStatus({ membership: member, tests: [], preEmploymentFilingOnFile: true, clearinghouse: "current" }).preEmployment).toBe("on-file");
    expect(deriveDaStatus({ membership: member, tests: [t({ testType: "PreEmployment", result: "Pending", orderedOn: "2026-06-01" })], preEmploymentFilingOnFile: false, clearinghouse: "current" })).toMatchObject({ preEmployment: "pending", reasons: ["Pre-employment result pending"] });
  });
  it("not-cleared on a Positive or Refusal until a ReturnToDuty negative follows — a FollowUp negative does not clear it", () => {
    const base = { membership: member, preEmploymentFilingOnFile: true, clearinghouse: "current" as const };
    const positive = t({ testType: "Random", result: "Positive", orderedOn: "2026-03-01" });
    expect(deriveDaStatus({ ...base, tests: [positive] })).toMatchObject({ verdict: "not-cleared", openViolation: true });
    expect(deriveDaStatus({ ...base, tests: [t({ testType: "ReasonableSuspicion", result: "Refusal", orderedOn: "2026-03-01" })] }).verdict).toBe("not-cleared");
    expect(deriveDaStatus({ ...base, tests: [positive, t({ testType: "FollowUp", result: "Negative", orderedOn: "2026-04-01" })] }).verdict).toBe("not-cleared");
    expect(deriveDaStatus({ ...base, tests: [positive, t({ testType: "ReturnToDuty", result: "Negative", orderedOn: "2026-04-01" })] })).toMatchObject({ verdict: "cleared", openViolation: false });
    // a later violation re-opens it even after an earlier RTD
    expect(deriveDaStatus({ ...base, tests: [positive, t({ testType: "ReturnToDuty", result: "Negative", orderedOn: "2026-04-01" }), t({ testType: "FollowUp", result: "Positive", orderedOn: "2026-05-01" })] }).verdict).toBe("not-cleared");
  });
  it("voided tests contribute nothing; Cancelled is neither negative nor a violation", () => {
    const base = { membership: member, preEmploymentFilingOnFile: true, clearinghouse: "current" as const };
    expect(deriveDaStatus({ ...base, tests: [{ ...t({ testType: "Random", result: "Positive", orderedOn: "2026-03-01" }), voidedAt: "2026-03-02T00:00:00.000Z" }] })).toMatchObject({ verdict: "cleared", lastTestOn: null });
    expect(deriveDaStatus({ ...base, tests: [t({ testType: "Random", result: "Cancelled", orderedOn: "2026-03-01" })] })).toMatchObject({ verdict: "cleared", lastRandomOn: "2026-03-01", openViolation: false });
  });
  it("clearinghouse null (no catalog spec) adds no reason; missing / due soon do", () => {
    const base = { membership: member, tests: [], preEmploymentFilingOnFile: true };
    expect(deriveDaStatus({ ...base, clearinghouse: null }).reasons).toEqual([]);
    expect(deriveDaStatus({ ...base, clearinghouse: "missingDocument" }).reasons).toEqual(["No Clearinghouse query on file"]);
    expect(deriveDaStatus({ ...base, clearinghouse: "expiringSoon" }).reasons).toEqual(["Clearinghouse query due soon"]);
  });
});
