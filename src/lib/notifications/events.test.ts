import { describe, expect, it } from "vitest";
import { deriveEvents, digestEmail } from "./events";
import { effectiveRules } from "./rules";

const rules = effectiveRules([]);
const doc = (versionId: string, daysLeft: number) => ({ versionId, subjectName: "Ann", category: "MedicalCard", categoryLabel: "Medical card", expirationDate: "2026-10-01", daysLeft });

describe("deriveEvents — one event per crossed (kind, subject, leadDays)", () => {
  it("a doc 5 days out fires 30 and 7; 20 days out fires only 30; 45 days out fires nothing", () => {
    const ev = deriveEvents({ rules, compliance: [doc("v5", 5), doc("v20", 20), doc("v45", 45)], maintenance: [], insurance: [] });
    expect(ev.map((e) => `${e.subjectKey}@${e.leadDays}`).sort()).toEqual(["v20@30", "v5@30", "v5@7"]);
    expect(ev[0]!.channels).toEqual(["in-app", "email"]);
    expect(ev.find((e) => e.subjectKey === "v5" && e.leadDays === 7)!.body).toContain("due in 5 days");
  });
  it("maintenance: day-based uses daysRemaining; miles-only fires on state under the smallest lead; insurance skips cancelled/future", () => {
    const ev = deriveEvents({
      rules,
      compliance: [],
      maintenance: [
        { scheduleId: "s1", unitLabel: "Truck 101", unitHref: "/fleet/truck/t1?tab=maintenance", serviceLabel: "Oil change", state: "overdue", daysRemaining: -3, milesRemaining: null },
        { scheduleId: "s2", unitLabel: "Truck 102", unitHref: "/fleet/truck/t2?tab=maintenance", serviceLabel: "Brakes", state: "due-soon", daysRemaining: null, milesRemaining: 400 },
        { scheduleId: "s3", unitLabel: "Truck 103", unitHref: "/fleet/truck/t3?tab=maintenance", serviceLabel: "Tires", state: "ok", daysRemaining: 90, milesRemaining: null },
      ],
      insurance: [
        { policyId: "p1", coverageLabel: "Cargo", insurerName: "X", policyNumber: "1", expiresOn: "2026-09-10", daysLeft: 3, cancelled: false, future: false },
        { policyId: "p2", coverageLabel: "Cargo", insurerName: "X", policyNumber: "2", expiresOn: "2026-09-10", daysLeft: 3, cancelled: true, future: false },
        { policyId: "p3", coverageLabel: "Cargo", insurerName: "X", policyNumber: "3", expiresOn: "2026-09-10", daysLeft: 3, cancelled: false, future: true },
      ],
    });
    expect(ev.map((e) => `${e.kind}:${e.subjectKey}@${e.leadDays}`).sort()).toEqual(["insurance-expiring:p1@30", "insurance-expiring:p1@7", "maintenance-due:s1@30", "maintenance-due:s1@7", "maintenance-due:s2@7"]);
    expect(ev.find((e) => e.subjectKey === "s1")!.body).toContain("3 days overdue");
    expect(ev.find((e) => e.subjectKey === "s2")!.body).toContain("due in 400 mi");
  });
  it("a rule with every channel off produces no event; the digest lists each subject once", () => {
    const off = effectiveRules([{ kind: "compliance-expiring", channel: "in-app", leadDays: 30, enabled: false }, { kind: "compliance-expiring", channel: "email", leadDays: 30, enabled: false }]);
    const ev = deriveEvents({ rules: off, compliance: [doc("v5", 5)], maintenance: [], insurance: [] });
    expect(ev.map((e) => e.leadDays)).toEqual([7]);
    const both = deriveEvents({ rules, compliance: [doc("v5", 5)], maintenance: [], insurance: [] });
    const mail = digestEmail("Acme Haul", both);
    expect(mail.subject).toBe("Acme Haul: 1 item needs attention");
    expect(mail.body.split("\n").filter((l) => l.startsWith("•"))).toHaveLength(1);
  });
});
