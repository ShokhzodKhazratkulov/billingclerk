import { describe, expect, it } from "vitest";
import type { TripCompensationPreview } from "./compensation-contract";
import {
  IDLE_TRIP_CLOSEOUT_PAY,
  tripCloseoutPayNotice,
  tripCloseoutPayOffered,
  type TripCloseoutPayState,
} from "./closeout-pay";

function preview(
  active: TripCompensationPreview["activeCompensation"] = null
): TripCompensationPreview {
  return {
    tripId: "trip-1",
    tripNumber: "TRIP-1001",
    driverId: "driver-1",
    completedAt: "2026-08-25T15:00:00.000Z",
    policy: null,
    calculation: {
      policyId: null,
      basis: "Manual",
      grossBasisCents: 480_000,
      driverPayCents: 132_000,
      contributionCents: 348_000,
      components: [{ kind: "manual", amountCents: 132_000 }],
    },
    context: { loadCount: 3, vehicleCount: 4, mileageBasisMiles: null, stopCount: 6 },
    loads: [{ loadId: "load-1", allocatedGrossCents: 480_000 }],
    activeCompensation: active,
  };
}

function state(patch: Partial<TripCloseoutPayState> = {}): TripCloseoutPayState {
  return { ...IDLE_TRIP_CLOSEOUT_PAY, ...patch };
}

describe("tripCloseoutPayOffered", () => {
  it.each(["owner", "admin", "accountant"])("offers the step to %s when pay is on", (role) => {
    expect(tripCloseoutPayOffered({ driverPayEnabled: true, role })).toBe(true);
  });

  it.each(["dispatcher", "driver", "readonly", undefined])(
    "never offers a step %s would be refused for",
    (role) => {
      expect(tripCloseoutPayOffered({ driverPayEnabled: true, role })).toBe(false);
    }
  );

  it.each([false, undefined])(
    "never offers the step while the org switch reads %s",
    (driverPayEnabled) => {
      expect(tripCloseoutPayOffered({ driverPayEnabled, role: "admin" })).toBe(false);
    }
  );
});

describe("tripCloseoutPayNotice keeps the completion and the pay step separate", () => {
  it("says nothing at all while the step is idle or merely armed", () => {
    expect(tripCloseoutPayNotice(state())).toBeNull();
    expect(tripCloseoutPayNotice(state({ phase: "armed" }))).toBeNull();
  });

  it("reports BOTH truths when the Trip completed and the pay step was refused", () => {
    const notice = tripCloseoutPayNotice(
      state({
        phase: "failed",
        completed: true,
        failedStep: "confirm",
        failure: {
          status: 409,
          code: "trip_compensation_exists",
          message: "This Trip already has an active compensation record.",
        },
      })
    );

    expect(notice).not.toBeNull();
    if (!notice) return;
    // Truth 1 — the completion happened and is not undone.
    expect(notice.completionLine).toContain("this Trip is Completed");
    expect(notice.completionLine).toContain("Nothing in the pay step below can undo that");
    // Truth 2 — the pay step, and only the pay step, failed. This refusal
    // means a record ALREADY EXISTS, so the notice must not claim none does.
    expect(notice.headline).toBe("The Trip is completed. Driver pay was NOT recorded.");
    expect(notice.lines.join(" ")).toContain(
      "A pay record already exists for this Trip; nothing was added."
    );
    expect(notice.lines.join(" ")).not.toContain("No pay record was created");
    expect(notice.lines.join(" ")).toContain("Financial tab");
    expect(notice.serverMessage).toEqual({
      message: "This Trip already has an active compensation record.",
      code: "trip_compensation_exists",
    });
    // No amount was returned, so none is shown — not a $0.
    expect(notice.payCents).toBeNull();
    expect(notice.tone).toBe("danger");
  });

  it("still says nothing was created for a refusal that really created nothing", () => {
    const notice = tripCloseoutPayNotice(
      state({
        phase: "failed",
        completed: true,
        failedStep: "confirm",
        failure: {
          status: 409,
          code: "trip_compensation_settled",
          message: "This Trip is already part of a driver settlement.",
        },
      })
    );

    expect(notice?.lines.join(" ")).toContain("No pay record was created");
    expect(notice?.lines.join(" ")).not.toContain("A pay record already exists");
  });

  it("names the calculating step when the FIRST post is the one that refused", () => {
    const notice = tripCloseoutPayNotice(
      state({
        phase: "failed",
        completed: true,
        failedStep: "preview",
        failure: {
          status: 422,
          code: "trip_compensation_policy_not_found",
          message: "No Trip pay policy applies to this driver.",
        },
      })
    );

    expect(notice?.lines[0]).toContain("calculating");
    expect(notice?.completionLine).toContain("Completed");
    expect(notice?.serverMessage?.code).toBe("trip_compensation_policy_not_found");
  });

  it("falls back to the HTTP status when the server sent no code", () => {
    const notice = tripCloseoutPayNotice(
      state({
        phase: "failed",
        completed: true,
        failedStep: "confirm",
        failure: { status: 500, code: null, message: "Server error." },
      })
    );

    expect(notice?.serverMessage).toEqual({ message: "Server error.", code: "http_500" });
  });

  it("shows only the server's own amount while awaiting an explicit confirm", () => {
    const notice = tripCloseoutPayNotice(
      state({ phase: "review", completed: true, preview: preview() })
    );

    expect(notice?.headline).toBe("Review the calculated driver pay");
    expect(notice?.payCents).toBe(132_000);
    expect(notice?.lines.join(" ")).toContain("Nothing is owed until it is confirmed");
    expect(notice?.serverMessage).toBeNull();
  });

  it("warns instead of promising when the Trip already holds a pay record", () => {
    const notice = tripCloseoutPayNotice(
      state({
        phase: "review",
        completed: true,
        preview: preview({
          id: "comp-1",
          status: "Draft",
          driverPayCents: 132_000,
          confirmedAt: null,
        }),
      })
    );

    expect(notice?.tone).toBe("warning");
    expect(notice?.lines.join(" ")).toContain("already holds a Draft pay record");
    expect(notice?.lines.join(" ")).toContain("refuse a second one");
  });

  it("shows no amount at all while a step is still in flight", () => {
    for (const phase of ["calculating", "recording"] as const) {
      const notice = tripCloseoutPayNotice(state({ phase, completed: true, preview: null }));

      expect(notice?.payCents).toBeNull();
      expect(notice?.serverMessage).toBeNull();
      expect(notice?.completionLine).toContain("Completed");
    }
  });

  it("reports a recorded amount and where to undo it", () => {
    const notice = tripCloseoutPayNotice(
      state({ phase: "recorded", completed: true, preview: preview() })
    );

    expect(notice?.tone).toBe("success");
    expect(notice?.payCents).toBe(132_000);
    expect(notice?.lines.join(" ")).toContain("Voiding it");
  });
});
