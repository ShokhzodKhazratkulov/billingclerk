import { describe, expect, it } from "vitest";
import type { OrgSession } from "@/lib/require-auth";
import { officeActorFromSession } from "./office-actor";

function session(role: string): OrgSession {
  return {
    userId: "user-1",
    email: "dispatch@example.test",
    orgId: "org-1",
    role,
  };
}

describe("officeActorFromSession", () => {
  it("lifts an office session into a driver-less MobileContext", () => {
    for (const role of ["owner", "admin", "dispatcher"] as const) {
      const actor = officeActorFromSession(session(role));
      expect(actor).toEqual({
        userId: "user-1",
        email: "dispatch@example.test",
        orgId: "org-1",
        role,
        driverId: null,
      });
    }
  });

  it("keeps driverId NULL — an office actor never impersonates a driver", () => {
    // Load-bearing: authorDriverId null is what makes the message read as
    // office-authored and the push title "Dispatch message".
    expect(officeActorFromSession(session("dispatcher")).driverId).toBeNull();
  });

  it("THROWS for every role that may not act on the operations inbox", () => {
    for (const role of ["driver", "accountant", "readonly"]) {
      expect(() => officeActorFromSession(session(role))).toThrow(
        /may not act on the operations inbox/
      );
    }
  });

  it("throws for an unknown/garbage role rather than defaulting it in", () => {
    for (const role of ["", "OWNER", "superuser", "system"]) {
      expect(() => officeActorFromSession(session(role))).toThrow(
        /may not act on the operations inbox/
      );
    }
  });

  it("does not mutate the session it was given", () => {
    const original = session("admin");
    officeActorFromSession(original);
    expect(original).toEqual({
      userId: "user-1",
      email: "dispatch@example.test",
      orgId: "org-1",
      role: "admin",
    });
  });
});
