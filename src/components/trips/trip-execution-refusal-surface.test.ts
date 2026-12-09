/**
 * HS-7: an execute refusal must be visible where the action was taken.
 *
 * Live UAT (prod org_trip_pilot, 2026-08-25): "Confirm pickup" on an InProgress
 * Trip answered 409 `{"code":"trip_custody_blocked", ...}` and the panel showed
 * nothing at all — the panel discarded `execute.error` and the only channel was
 * a transient corner toast fired from use-trip-mutations' shared onError.
 *
 * These assertions are red on the pre-fix panel: the rendered HTML contains the
 * buttons but not one character of the server's sentence.
 */
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RequestJsonError } from "@/lib/hooks/request-json";
import type { TripDetail } from "@/lib/trips/types";

const CUSTODY_SENTENCE =
  "Sign the complete pickup inspection for this vehicle before recording pickup.";

const executeState: { error: unknown } = { error: null };

vi.mock("@/lib/hooks/use-trip-mutations", () => {
  const idle = () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null });
  return {
    useMarkTripReady: idle,
    useReleaseTrip: idle,
    useAmendTrip: idle,
    useCompleteTrip: idle,
    useCancelTrip: idle,
    useExecuteTrip: () => ({
      mutate: vi.fn(),
      reset: vi.fn(),
      isPending: false,
      error: executeState.error,
    }),
  };
});

vi.mock("@/components/kit/confirm", () => ({
  useConfirm: () => async () => true,
}));

const { TripExecutionQuickActions } = await import("./trip-lifecycle-actions");

function tripFixture(): TripDetail {
  return {
    id: "trip-1",
    tripNumber: "TRIP-1042",
    status: "InProgress",
    version: 4,
    stops: [
      {
        id: "stop-1",
        sequence: 1,
        name: "Manheim Dallas",
        city: "Dallas",
        state: "TX",
        purpose: "Pickup",
        status: "Arrived",
        appointmentStartAt: null,
        appointmentEndAt: null,
        plannedArrivalAt: null,
        actualArrivalAt: "2026-08-25T14:00:00.000Z",
        actualDepartureAt: null,
      },
    ],
    movements: [
      {
        id: "movement-1",
        loadId: "load-1",
        vehicleId: "vehicle-1",
        vehicleLabel: "2021 Kia Telluride",
        pickupStopId: "stop-1",
        deliveryStopId: "stop-2",
        capacityUnits: 1,
        status: "Planned",
      },
    ],
  } as unknown as TripDetail;
}

afterEach(() => {
  executeState.error = null;
});

describe("Trip execution refusal surface", () => {
  it("renders the server's custody sentence next to the refused button", () => {
    executeState.error = new RequestJsonError(CUSTODY_SENTENCE, 409, "trip_custody_blocked");

    const html = renderToString(
      createElement(TripExecutionQuickActions, { trip: tripFixture(), role: "dispatcher" })
    );

    expect(html).toContain("Confirm pickup");
    expect(html).toContain(CUSTODY_SENTENCE);
    expect(html).toContain('role="alert"');
    expect(html).toContain('data-refusal-code="trip_custody_blocked"');
  });

  it("renders every other execute refusal code the same way", () => {
    for (const [code, message] of [
      ["stop_state_conflict", "Arrive at this stop before marking it departed."],
      ["trip_not_in_progress", "Start the Trip before moving freight."],
      ["trip_driver_mismatch", "This Trip is assigned to another driver."],
    ] as const) {
      executeState.error = new RequestJsonError(message, 409, code);
      const html = renderToString(
        createElement(TripExecutionQuickActions, { trip: tripFixture(), role: "driver" })
      );
      expect(html).toContain(message);
    }
  });

  it("shows no alert when nothing was refused", () => {
    const html = renderToString(
      createElement(TripExecutionQuickActions, { trip: tripFixture(), role: "dispatcher" })
    );

    expect(html).toContain("Confirm pickup");
    expect(html).not.toContain('role="alert"');
  });
});

describe("Depart decision support wiring", () => {
  it("routes Depart through the unrecorded-freight confirmation before mutating", () => {
    const source = readFileSync(new URL("./trip-lifecycle-actions.tsx", import.meta.url), "utf8")
      // Strip comments so this reads the CODE, never its own explanation.
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");

    expect(source).toMatch(/const departStop = async \(stop: TripStopSummary\) => \{/);
    const body = source.slice(source.indexOf("const departStop"));
    const confirmAt = body.indexOf("await confirm(");
    const mutateAt = body.indexOf('run("depart_stop", stop.id)');
    expect(confirmAt).toBeGreaterThan(-1);
    expect(mutateAt).toBeGreaterThan(confirmAt);
    expect(body).toContain("if (!proceed) return;");
    // The Depart button must not bypass the prompt.
    expect(source).not.toMatch(/run\(canArrive \? "arrive_stop" : "depart_stop"/);
    expect(source).toContain("else void departStop(stop);");
  });
});
