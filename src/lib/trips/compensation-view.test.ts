import { describe, expect, it } from "vitest";
import type { TripCompensationPreview } from "./compensation-contract";
import {
  acceptsManualDriverPay,
  blockedDriverPayView,
  compensationComponentLabel,
  deriveTripDriverPayView,
  formatDriverShareBps,
  parseManualDriverPayDollars,
  summarizeTripPayHistory,
  type TripDriverPayViewInput,
} from "./compensation-view";

const NO_HISTORY = { confirmedAt: null, voidedAt: null, recordStands: false };

function input(overrides: Partial<TripDriverPayViewInput>): TripDriverPayViewInput {
  return {
    driverPayEnabled: true,
    role: "admin",
    tripCompleted: true,
    history: NO_HISTORY,
    preview: undefined,
    failure: null,
    ...overrides,
  };
}

function preview(
  active: TripCompensationPreview["activeCompensation"] = null
): TripCompensationPreview {
  return {
    tripId: "trip-1",
    tripNumber: "TRIP-1001",
    driverId: "driver-1",
    completedAt: "2026-08-20T15:00:00.000Z",
    policy: {
      id: "policy-1",
      driverId: "driver-1",
      driverName: "Ravshan",
      executionScope: "Trip",
      basis: "PercentGross",
      percentBps: 2_750,
      flatCents: null,
      perVehicleCents: null,
      perMileCents: null,
      perStopCents: null,
      effectiveFrom: "2026-01-01T00:00:00.000Z",
      effectiveTo: null,
    },
    calculation: {
      policyId: "policy-1",
      basis: "PercentGross",
      grossBasisCents: 480_000,
      driverPayCents: 132_000,
      contributionCents: 348_000,
      components: [{ kind: "percentGross", amountCents: 132_000, percentBps: 2_750 }],
    },
    context: { loadCount: 3, vehicleCount: 4, mileageBasisMiles: 812, stopCount: 6 },
    loads: [{ loadId: "load-1", allocatedGrossCents: 480_000 }],
    activeCompensation: active,
  };
}

describe("deriveTripDriverPayView", () => {
  it("keeps the not-configured state while the org switch is off", () => {
    expect(deriveTripDriverPayView(input({ driverPayEnabled: false }))).toEqual({
      kind: "feature_disabled",
    });
  });

  it("keeps the void path reachable when the switch is off over a standing record", () => {
    const view = deriveTripDriverPayView(
      input({
        driverPayEnabled: false,
        history: {
          confirmedAt: "2026-08-21T12:00:00.000Z",
          voidedAt: null,
          recordStands: true,
        },
      })
    );

    expect(view).toEqual({
      kind: "feature_disabled_recorded",
      confirmedAt: "2026-08-21T12:00:00.000Z",
    });
  });

  it("returns to plain not-configured once that record was voided", () => {
    expect(
      deriveTripDriverPayView(
        input({
          driverPayEnabled: false,
          history: {
            confirmedAt: "2026-08-21T12:00:00.000Z",
            voidedAt: "2026-08-22T12:00:00.000Z",
            recordStands: false,
          },
        })
      )
    ).toEqual({ kind: "feature_disabled" });
  });

  it("does not ask the server for pay on a Trip that is not Completed", () => {
    expect(deriveTripDriverPayView(input({ tripCompleted: false }))).toEqual({
      kind: "awaiting_completion",
    });
  });

  it("names a role without the server read grant instead of showing a raw refusal", () => {
    for (const role of ["driver", "readonly"]) {
      expect(
        deriveTripDriverPayView(
          input({ role, failure: { status: 403, code: null, message: "Forbidden" } })
        )
      ).toEqual({ kind: "role_hidden" });
    }
  });

  it("waits for both the settings and identity reads before deciding", () => {
    expect(deriveTripDriverPayView(input({ driverPayEnabled: undefined }))).toEqual({
      kind: "loading",
    });
    expect(deriveTripDriverPayView(input({ role: undefined }))).toEqual({ kind: "loading" });
  });

  it("names an unreadable settings read rather than spinning forever", () => {
    const view = deriveTripDriverPayView(
      input({
        driverPayEnabled: undefined,
        failure: { status: 500, code: null, message: "Request failed (500)" },
      })
    );

    expect(view.kind).toBe("blocked");
  });

  it("separates a previewed Trip from one that already carries a record", () => {
    const unconfirmed = deriveTripDriverPayView(
      input({ role: "accountant", preview: preview() })
    );
    const record = {
      id: "comp-1",
      status: "Confirmed" as const,
      driverPayCents: 132_000,
      confirmedAt: "2026-08-21T12:00:00.000Z",
    };
    const recorded = deriveTripDriverPayView(
      input({ role: "accountant", preview: preview(record) })
    );

    expect(unconfirmed).toEqual({ kind: "unconfirmed", preview: preview(), manual: false });
    expect(recorded.kind).toBe("recorded");
    expect(recorded.kind === "recorded" ? recorded.record : null).toEqual(record);
  });

  it("marks a preview built from an operator-entered amount as manual", () => {
    const view = deriveTripDriverPayView(input({ preview: preview(), manual: true }));

    expect(view).toEqual({ kind: "unconfirmed", preview: preview(), manual: true });
  });
});

describe("manual driver-pay entry", () => {
  it("offers manual entry for exactly the refusals a manual amount can clear", () => {
    expect(acceptsManualDriverPay("trip_compensation_policy_not_found")).toBe(true);
    expect(acceptsManualDriverPay("trip_compensation_manual_pay_missing")).toBe(true);
    for (const code of [
      "trip_not_completed",
      "trip_driver_missing",
      "trip_compensation_mileage_missing",
      "trip_compensation_source_invalid",
      "TRIP_DRIVER_PAY_DISABLED",
      "response_invalid",
    ]) {
      expect(acceptsManualDriverPay(code)).toBe(false);
    }
  });

  it("converts a dollars string to integer cents exactly once, with rounding", () => {
    expect(parseManualDriverPayDollars("1,250.50")).toEqual({ ok: true, cents: 125_050 });
    expect(parseManualDriverPayDollars("$1250.505")).toEqual({ ok: true, cents: 125_051 });
    expect(parseManualDriverPayDollars(" 900 ")).toEqual({ ok: true, cents: 90_000 });
    expect(parseManualDriverPayDollars(".75")).toEqual({ ok: true, cents: 75 });
  });

  it("refuses a partial parse instead of silently booking its numeric prefix", () => {
    for (const raw of ["12-15-2026", "1200 USD / 2 cars", "abc", "1,2,3", "-40"]) {
      const parsed = parseManualDriverPayDollars(raw);
      expect(parsed.ok, raw).toBe(false);
      expect(parsed.ok ? "" : parsed.message).toContain("dollar amount");
    }
  });

  it("refuses an empty field and an amount past the integer-cents ceiling", () => {
    expect(parseManualDriverPayDollars("")).toEqual({
      ok: false,
      message: "Enter the manual driver-pay amount.",
    });
    const huge = parseManualDriverPayDollars("21474836.48");
    expect(huge.ok).toBe(false);
    expect(huge.ok ? "" : huge.message).toContain("larger than the server can store");
  });
});

describe("blockedDriverPayView", () => {
  const codes = [
    "TRIP_DRIVER_PAY_DISABLED",
    "TRIP_OPERATIONS_DISABLED",
    "trip_not_found",
    "trip_driver_missing",
    "trip_not_completed",
    "trip_compensation_policy_not_found",
    "trip_compensation_mileage_missing",
    "trip_compensation_manual_pay_missing",
    "trip_compensation_source_invalid",
  ];

  it.each(codes)("gives %s an explicit headline, guidance, and the server message", (code) => {
    const view = blockedDriverPayView({ status: 422, code, message: "Server explanation." });

    expect(view.headline.length).toBeGreaterThan(10);
    expect(view.guidance.length).toBeGreaterThan(10);
    expect(view.serverMessage).toBe("Server explanation.");
    expect(view.code).toBe(code);
  });

  it("marks only trip_not_completed as cleared by office closeout", () => {
    for (const code of codes) {
      expect(
        blockedDriverPayView({ status: 409, code, message: "m" }).awaitingCompletion
      ).toBe(code === "trip_not_completed");
    }
  });

  it("names an unrecognized server code instead of leaving the state blank", () => {
    const view = blockedDriverPayView({
      status: 418,
      code: "trip_compensation_brand_new_failure",
      message: "Something the UI has never seen.",
    });

    expect(view.code).toBe("trip_compensation_brand_new_failure");
    expect(view.guidance).toContain("418");
    expect(view.guidance).toContain("trip_compensation_brand_new_failure");
    expect(view.serverMessage).toBe("Something the UI has never seen.");
  });

  it("falls back to the HTTP status when the server sent no code", () => {
    const view = blockedDriverPayView({ status: 502, code: null, message: "Bad gateway" });

    expect(view.code).toBe("http_502");
    expect(view.headline).not.toBe("");
  });
});

describe("summarizeTripPayHistory", () => {
  it("reports the most recent confirm and void from Trip command history", () => {
    expect(
      summarizeTripPayHistory([
        { command: "confirm_compensation", createdAt: "2026-08-21T12:00:00.000Z" },
        { command: "void_compensation", createdAt: "2026-08-22T12:00:00.000Z" },
        { command: "void_compensation", createdAt: "2026-08-23T09:00:00.000Z" },
      ])
    ).toEqual({
      confirmedAt: "2026-08-21T12:00:00.000Z",
      voidedAt: "2026-08-23T09:00:00.000Z",
      recordStands: false,
    });
  });

  it("treats a confirm after the last void as a record that still stands", () => {
    expect(
      summarizeTripPayHistory([
        { command: "void_compensation", createdAt: "2026-08-22T12:00:00.000Z" },
        { command: "confirm_compensation", createdAt: "2026-08-24T08:00:00.000Z" },
        { command: "stop_arrived", createdAt: "2026-08-24T09:00:00.000Z" },
      ])
    ).toEqual({
      confirmedAt: "2026-08-24T08:00:00.000Z",
      voidedAt: "2026-08-22T12:00:00.000Z",
      recordStands: true,
    });
  });

  it("reports nothing when no pay command was recorded", () => {
    expect(summarizeTripPayHistory([{ command: "completed", createdAt: "2026-08-21T12:00:00.000Z" }]))
      .toEqual({ confirmedAt: null, voidedAt: null, recordStands: false });
  });
});

describe("driver share display", () => {
  it("renders basis points as the driver's percent share", () => {
    expect(formatDriverShareBps(2_750)).toBe("27.50%");
    expect(formatDriverShareBps(0)).toBe("0.00%");
    expect(formatDriverShareBps(10_000)).toBe("100.00%");
  });

  it("labels every compensation component kind the calculator can emit", () => {
    for (const kind of [
      "percentGross",
      "flatTrip",
      "flatLoad",
      "vehicle",
      "mile",
      "stop",
      "manual",
    ] as const) {
      expect(compensationComponentLabel(kind).length).toBeGreaterThan(3);
    }
  });
});
