import { describe, expect, it } from "vitest";
import { driverAccountState, invitationStatus, type InviteRow } from "./team-access";

describe("invitation expiry", () => {
  const now = new Date("2026-09-18T12:00:00Z");
  it("expires at the boundary but preserves accepted history", () => {
    expect(invitationStatus({ acceptedAt: null, expiresAt: now }, now)).toBe("expired");
    expect(invitationStatus({ acceptedAt: now, expiresAt: now }, now)).toBe("accepted");
    expect(invitationStatus({ acceptedAt: null, expiresAt: new Date(now.getTime() + 1) }, now)).toBe("pending");
  });
  it("preserves legacy invitations without an expiry", () => {
    expect(invitationStatus({ acceptedAt: null, expiresAt: null }, now)).toBe("pending");
  });
});

describe("driver access readiness", () => {
  const driver = { id: "d1", name: "Driver", status: "Active", email: "contact@example.com" };
  const invite: InviteRow = { id: "i1", email: "invited@example.com", role: "driver", driverId: "d1", acceptedAt: null, invitedBy: null, expiresAt: "2020-01-01", status: "expired" };
  it("never equates a contact email with a linked account", () => {
    expect(driverAccountState(driver, [], []).label).toBe("Not invited");
    expect(driverAccountState({ ...driver, email: null }, [], []).label).toBe("Google email needed");
  });
  it("renews the invited identity rather than substituting the contact email", () => {
    expect(driverAccountState(driver, [], [invite])).toMatchObject({ label: "Invitation expired", email: invite.email });
  });
  it("keeps a suspended account distinct and respects the actual linked identity", () => {
    expect(driverAccountState(driver, [{ id: "m1", role: "driver", status: "suspended", driverId: "d1", user: { email: "linked@example.com" } }], [invite])).toMatchObject({ label: "Account suspended", email: "linked@example.com" });
  });
});
