import { describe, expect, it } from "vitest";
import { mobileCapabilitiesForRole } from "./capabilities";

describe("mobileCapabilitiesForRole", () => {
  it("limits driver accounts to their work, inspections, and location sharing", () => {
    expect(mobileCapabilitiesForRole("driver")).toEqual([
      "loads.view",
      "notifications.register",
      "inspections.capture",
      "messages.view",
      "messages.send",
      "location.share",
      "settlements.view.own",
      "expenses.submit",
      "cod.report",
      "pti.submit",
    ]);
  });

  it("does not grant pti.submit to office roles in this slice (driver-only submission)", () => {
    for (const role of ["owner", "admin", "dispatcher", "accountant", "readonly"] as const) {
      expect(mobileCapabilitiesForRole(role)).not.toContain("pti.submit");
    }
  });

  it("lets a driver report COD cash but never manage money", () => {
    const capabilities = mobileCapabilitiesForRole("driver");
    expect(capabilities).toContain("cod.report");
    expect(capabilities).not.toContain("money.manage");
    expect(capabilities).not.toContain("money.view");
  });

  it("does not grant COD reporting to dispatchers or read-only accounts", () => {
    for (const role of ["dispatcher", "readonly"] as const) {
      expect(mobileCapabilitiesForRole(role)).not.toContain("cod.report");
    }
  });

  it("lets a driver submit expenses but never approve one", () => {
    const capabilities = mobileCapabilitiesForRole("driver");
    expect(capabilities).toContain("expenses.submit");
    expect(capabilities).not.toContain("expenses.approve");
  });

  it("gives money roles approval but not submission", () => {
    for (const role of ["owner", "admin", "accountant"] as const) {
      const capabilities = mobileCapabilitiesForRole(role);
      expect(capabilities).toContain("expenses.approve");
      expect(capabilities).not.toContain("expenses.submit");
    }
  });

  it("does not grant expense approval to dispatchers or read-only accounts", () => {
    for (const role of ["dispatcher", "readonly"] as const) {
      expect(mobileCapabilitiesForRole(role)).not.toContain("expenses.approve");
    }
  });

  it("does not grant money mutation or team management to read-only accounts", () => {
    const capabilities = mobileCapabilitiesForRole("readonly");
    expect(capabilities).toContain("loads.view");
    expect(capabilities).toContain("reports.view");
    expect(capabilities).not.toContain("money.manage");
    expect(capabilities).not.toContain("team.manage");
  });

  it("gives owners all mobile work surfaces", () => {
    expect(mobileCapabilitiesForRole("owner")).toEqual(
      expect.arrayContaining([
        "loads.view",
        "loads.manage",
        "dispatch.manage",
        "money.view",
        "money.manage",
        "inspections.capture",
        "team.view",
        "team.manage",
        "messages.view",
        "messages.send",
        "location.view",
        "notifications.register",
        "reports.view",
      ])
    );
  });
});
