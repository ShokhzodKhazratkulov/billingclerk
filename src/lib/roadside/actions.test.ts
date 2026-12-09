import { describe, expect, it } from "vitest";
import { actionFor, availableInspectionActions, type ActionInputs } from "./actions";

/**
 * §8.12 — every branch of the drawer's decision module. Falsified by letting
 * a dispatcher reopen (the "reopen is admin-only" case goes red).
 */
const base: ActionInputs = { status: "Open", role: "dispatcher", archived: false, violationCount: 0, uncorrectedCount: 0 };
const get = (i: Partial<ActionInputs>, key: Parameters<typeof actionFor>[1]) =>
  actionFor(availableInspectionActions({ ...base, ...i }), key);

describe("availableInspectionActions", () => {
  it("readonly / accountant get every action disabled with the role reason", () => {
    for (const role of ["readonly", "accountant", undefined, null, "driver"]) {
      for (const key of ["editHeader", "mutateViolations", "certify", "close", "uploadReport"] as const) {
        expect(get({ role }, key)).toEqual({ key, enabled: false, reason: "Dispatcher or admin only" });
      }
      expect(get({ role }, "reopen").reason).toBe("Admins only");
      expect(get({ role }, "archive").reason).toBe("Admins only");
    }
  });

  it("a dispatcher may edit/mutate/certify/close/upload an Open row but never reopen or archive", () => {
    expect(get({ violationCount: 1 }, "editHeader").enabled).toBe(true);
    expect(get({}, "mutateViolations").enabled).toBe(true);
    expect(get({}, "uploadReport").enabled).toBe(true);
    expect(get({ status: "Closed" }, "reopen")).toEqual({ key: "reopen", enabled: false, reason: "Admins only" });
    expect(get({}, "archive")).toEqual({ key: "archive", enabled: false, reason: "Admins only" });
  });

  it("admin and owner may reopen a Closed/CorrectionCertified row and archive any row", () => {
    for (const role of ["admin", "owner"]) {
      expect(get({ role, status: "Closed" }, "reopen").enabled).toBe(true);
      expect(get({ role, status: "CorrectionCertified" }, "reopen").enabled).toBe(true);
      expect(get({ role, status: "Open" }, "reopen")).toEqual({ key: "reopen", enabled: false, reason: "Already open" });
      expect(get({ role }, "archive").enabled).toBe(true);
    }
  });

  it("certify: disabled with the count when violations are uncorrected; disabled on a clean report; enabled once all corrected", () => {
    expect(get({ violationCount: 2, uncorrectedCount: 1 }, "certify").reason).toBe("1 violation(s) not yet corrected");
    expect(get({ violationCount: 0 }, "certify").reason).toBe("Nothing to certify — a clean report is closed, not certified");
    expect(get({ violationCount: 2, uncorrectedCount: 0 }, "certify").enabled).toBe(true);
    expect(get({ status: "CorrectionCertified", violationCount: 2 }, "certify").reason).toBe("Cannot certify from CorrectionCertified");
    expect(get({ status: "Closed", violationCount: 2 }, "certify").reason).toBe("Cannot certify from Closed");
  });

  it("close: Open with violations needs the certification first; Open clean and CorrectionCertified may close; Closed cannot", () => {
    expect(get({ violationCount: 1 }, "close").reason).toBe("Certify the correction first");
    expect(get({ violationCount: 0 }, "close").enabled).toBe(true);
    expect(get({ status: "CorrectionCertified", violationCount: 3 }, "close").enabled).toBe(true);
    expect(get({ status: "Closed" }, "close").reason).toBe("Cannot close from Closed");
  });

  it("header, violations AND the report scan are FROZEN off-Open (F1 / C-30 / panel L1-F1) with the reopen hint", () => {
    for (const status of ["CorrectionCertified", "Closed"] as const) {
      expect(get({ status }, "editHeader")).toEqual({ key: "editHeader", enabled: false, reason: "Reopen to edit the header" });
      expect(get({ status }, "mutateViolations").reason).toBe("Violations are frozen once the correction is certified");
      expect(get({ status }, "uploadReport")).toEqual({ key: "uploadReport", enabled: false, reason: "Reopen to replace the report scan" });
    }
  });

  it("an archived row offers ONLY restore (admin) — nothing else", () => {
    const admin = availableInspectionActions({ ...base, archived: true, role: "admin" });
    expect(admin.filter((action) => action.enabled)).toEqual([
      { key: "restore", enabled: true, reason: null },
    ]);
    expect(get({ archived: true, role: "admin" }, "editHeader").reason).toBe("Archived");
    expect(get({ archived: true, role: "admin" }, "mutateViolations").reason).toBe("Archived");
    expect(get({ archived: true, role: "admin" }, "uploadReport").reason).toBe("Archived");
    expect(get({ archived: true, role: "dispatcher" }, "restore")).toEqual({
      key: "restore", enabled: false, reason: "Admins only",
    });
  });

  it("actionFor never invents an enabled action for an unknown key", () => {
    expect(actionFor([], "certify")).toEqual({ key: "certify", enabled: false, reason: "Unavailable" });
  });
});
