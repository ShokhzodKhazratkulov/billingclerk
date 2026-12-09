import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  parseTripCompensationPreviewResponse,
  type TripCompensationPreview,
} from "@/lib/trips/compensation-contract";
import {
  blockedDriverPayView,
  deriveTripDriverPayView,
  type TripDriverPayFailure,
  type TripDriverPayView,
  type TripPayHistory,
} from "@/lib/trips/compensation-view";
import {
  TripDriverPayPanel,
  type TripDriverPayPanelProps,
  type TripManualPayControl,
} from "./trip-driver-pay-panel";

function preview(
  active: TripCompensationPreview["activeCompensation"] = null,
  driverPayCents = 132_000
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
      driverPayCents,
      contributionCents: 348_000,
      components: [{ kind: "percentGross", amountCents: driverPayCents, percentBps: 2_750 }],
    },
    context: { loadCount: 3, vehicleCount: 4, mileageBasisMiles: 812, stopCount: 6 },
    loads: [{ loadId: "load-1", allocatedGrossCents: 480_000 }],
    activeCompensation: active,
  };
}

const NO_HISTORY = { confirmedAt: null, voidedAt: null, recordStands: false };

interface RenderOptions {
  role?: string;
  history?: TripPayHistory;
  pending?: boolean;
  writeError?: TripDriverPayFailure | null;
  manual?: TripManualPayControl | null;
  onConfirm?: () => void;
  onVoidRequest?: () => void;
}

function props(view: TripDriverPayView, options: RenderOptions = {}): TripDriverPayPanelProps {
  return {
    view,
    // "role" present but undefined must stay undefined — that is the identity
    // read still in flight, and it must not inherit a write-capable default.
    role: "role" in options ? options.role : "admin",
    history: options.history ?? NO_HISTORY,
    pending: options.pending ?? false,
    writeError: options.writeError ?? null,
    manual: options.manual ?? null,
    onConfirm: options.onConfirm ?? (() => undefined),
    onVoidRequest: options.onVoidRequest ?? (() => undefined),
  };
}

function render(view: TripDriverPayView, options: RenderOptions = {}): string {
  return renderToStaticMarkup(React.createElement(TripDriverPayPanel, props(view, options)));
}

interface ElementLike {
  props?: { children?: unknown; onClick?: unknown };
}

/** Find the rendered element whose text children include `text`. */
function findByText(node: unknown, text: string): ElementLike | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByText(child, text);
      if (found) return found;
    }
    return null;
  }
  const element = node as ElementLike;
  const children = element.props?.children;
  if (typeof children === "string" && children.includes(text)) return element;
  const found = findByText(children, text);
  if (found) return found;
  return null;
}

const BLOCKED_CODES = [
  "TRIP_DRIVER_PAY_DISABLED",
  "TRIP_OPERATIONS_DISABLED",
  "trip_not_found",
  "trip_driver_missing",
  "trip_not_completed",
  "trip_compensation_policy_not_found",
  "trip_compensation_mileage_missing",
  "trip_compensation_manual_pay_missing",
  "trip_compensation_source_invalid",
  "trip_compensation_settled",
  "trip_compensation_exists",
  "idempotency_collision",
  "response_invalid",
  "a_code_this_ui_has_never_seen",
];

describe("TripDriverPayPanel unavailable states", () => {
  it.each(BLOCKED_CODES)(
    "renders %s as explicit words, never a blank panel and never $0.00",
    (code) => {
      const html = render(
        blockedDriverPayView({ status: 422, code, message: "The server's own explanation." })
      );

      expect(html).toContain("The server&#x27;s own explanation.");
      expect(html).toContain(code);
      expect(html).not.toContain("$0.00");
      expect(html).not.toContain("$NaN");
      expect(html).toContain("Unavailable");
    }
  );

  it("explains the 409 trip_not_completed refusal beside a disabled Confirm control", () => {
    const html = render(
      blockedDriverPayView({
        status: 409,
        code: "trip_not_completed",
        message: "Complete the Trip before confirming driver pay.",
      })
    );

    expect(html).toContain("Driver pay opens after office closeout");
    expect(html).toContain("trip_not_completed");
    expect(html).toContain("Confirmation unlocks once office closeout completes this Trip.");
    expect(html).toContain("Confirm driver pay");
    expect(html).toContain("disabled");
    expect(html).not.toContain("$0.00");
  });

  it("keeps the not-configured copy while the org switch is off", () => {
    const html = render({ kind: "feature_disabled" });

    expect(html).toContain("not configured until Trip compensation is enabled");
    expect(html).toContain("Settings → Trip Operations");
    expect(html).not.toContain("Confirm driver pay");
    expect(html).not.toContain("$0.00");
  });

  it("names a role that may not read pay rather than drawing an empty tab", () => {
    const html = render({ kind: "role_hidden" }, { role: "driver" });

    expect(html).toContain("Driver pay is visible to dispatch, accounting, and administrators");
    expect(html).not.toContain("Confirm driver pay");
  });

  it("surfaces a refused write with its server message and code", () => {
    const html = render(
      deriveTripDriverPayView({
        driverPayEnabled: true,
        role: "admin",
        tripCompleted: true,
        history: NO_HISTORY,
        preview: preview(),
        failure: null,
      }),
      {
        writeError: {
          status: 409,
          code: "trip_compensation_load_in_use",
          message: "A load is already funding another active Trip compensation.",
        },
      }
    );

    expect(html).toContain("The last pay action was refused");
    expect(html).toContain("A load is already funding another active Trip compensation.");
    expect(html).toContain("trip_compensation_load_in_use");
  });
});

describe("TripDriverPayPanel calculated and recorded states", () => {
  it("renders only server-returned cents for an unconfirmed preview", () => {
    const html = render({ kind: "unconfirmed", preview: preview(), manual: false });

    expect(html).toContain("Calculated driver pay");
    expect(html).toContain("$1,320.00");
    expect(html).toContain("$4,800.00");
    expect(html).toContain("$3,480.00");
    expect(html).toContain("27.50% of Trip gross");
    expect(html).toContain("Percent of Trip gross");
    expect(html).toContain("PercentGross · Ravshan");
    expect(html).toContain("812 mi");
    expect(html).toContain("Confirm driver pay");
    expect(html).not.toContain("Void driver pay");
  });

  it("shows a Confirmed record as the paying amount with a void control", () => {
    const html = render({
      kind: "recorded",
      preview: preview({
        id: "comp-1",
        status: "Confirmed",
        driverPayCents: 132_000,
        confirmedAt: "2026-08-21T12:00:00.000Z",
      }),
      record: {
        id: "comp-1",
        status: "Confirmed",
        driverPayCents: 132_000,
        confirmedAt: "2026-08-21T12:00:00.000Z",
      },
    });

    expect(html).toContain("Confirmed driver pay");
    expect(html).toContain("$1,320.00");
    expect(html).toContain("Void driver pay");
    expect(html).not.toContain("Confirm driver pay");
    expect(html).not.toContain("The stored amount differs");
  });

  it("names stored-vs-recalculated drift instead of silently showing one number", () => {
    const html = render({
      kind: "recorded",
      preview: preview(
        { id: "comp-1", status: "Confirmed", driverPayCents: 132_000, confirmedAt: "2026-08-21T12:00:00.000Z" },
        140_000
      ),
      record: {
        id: "comp-1",
        status: "Confirmed",
        driverPayCents: 132_000,
        confirmedAt: "2026-08-21T12:00:00.000Z",
      },
    });

    expect(html).toContain("The stored amount differs from a fresh calculation");
    expect(html).toContain("Stored $1,320.00");
    expect(html).toContain("$1,400.00");
  });

  it("gives a Draft record an operator path out instead of a dead end", () => {
    const record = {
      id: "comp-1",
      status: "Draft" as const,
      driverPayCents: 132_000,
      confirmedAt: null,
    };
    const html = render({ kind: "recorded", preview: preview(record), record });

    expect(html).toContain("Draft driver pay");
    expect(html).toContain("Void draft pay");
    expect(html).toContain("A draft record blocks new pay for this Trip; voiding it clears the slot.");
    expect(html).toContain("$1,320.00");
    expect(html).not.toContain("Only a Confirmed record can be voided.");
  });

  it("wires the Draft void button to the void mutation, not a dead control", () => {
    const record = {
      id: "comp-1",
      status: "Draft" as const,
      driverPayCents: 132_000,
      confirmedAt: null,
    };
    const onVoidRequest = () => undefined;
    const tree = TripDriverPayPanel(
      props({ kind: "recorded", preview: preview(record), record }, { onVoidRequest })
    );
    const button = findByText(tree, "Void draft pay");

    expect(button).not.toBeNull();
    expect(button?.props?.onClick).toBe(onVoidRequest);
  });

  it("keeps the void path reachable when the org switch is off over a standing record", () => {
    const view: TripDriverPayView = {
      kind: "feature_disabled_recorded",
      confirmedAt: "2026-08-21T12:00:00.000Z",
    };
    const onVoidRequest = () => undefined;
    const html = render(view);
    const button = findByText(TripDriverPayPanel(props(view, { onVoidRequest })), "Void driver pay");

    expect(html).toContain("Trip pay is switched off, but a confirmed record still stands");
    expect(html).toContain("Voiding stays available for recovery");
    expect(html).not.toContain("$0.00");
    expect(html).not.toContain("no Trip pay is calculated, previewed, or owed here");
    expect(button?.props?.onClick).toBe(onVoidRequest);
  });

  it("does not ask the server for pay before closeout, and says so", () => {
    const html = render({ kind: "awaiting_completion" });

    expect(html).toContain("Driver pay opens after office closeout");
    expect(html).toContain("no pay has been requested from the server");
    expect(html).toContain("trip_not_completed");
    expect(html).not.toContain("Server said");
    expect(html).not.toContain("$0.00");
  });

  it("reports a voided record from Trip history without inventing an amount", () => {
    const html = render(
      { kind: "unconfirmed", preview: preview(), manual: false },
      { history: { confirmedAt: null, voidedAt: "2026-08-23T09:00:00.000Z", recordStands: false } }
    );

    expect(html).toContain("A previous pay record was voided");
    expect(html).toContain("A voided record pays nothing");
  });
});

describe("TripDriverPayPanel manual driver pay", () => {
  const control: TripManualPayControl = {
    value: "1,250.50",
    error: null,
    pending: false,
    onChange: () => undefined,
    onPreview: () => undefined,
  };

  it.each(["trip_compensation_policy_not_found", "trip_compensation_manual_pay_missing"])(
    "offers the manual amount entry for %s",
    (code) => {
      const html = render(
        blockedDriverPayView({ status: 422, code, message: "No policy." }),
        { manual: control }
      );

      expect(html).toContain("Manual driver pay for this Trip");
      expect(html).toContain("Calculate this amount");
      expect(html).toContain('value="1,250.50"');
      expect(html).toContain("Enter the manual amount above and calculate it before confirming.");
      expect(html).not.toContain("$0.00");
    }
  );

  it("shows an entry error verbatim and never converts it into an amount", () => {
    const html = render(
      blockedDriverPayView({
        status: 422,
        code: "trip_compensation_manual_pay_missing",
        message: "Manual driver pay is required",
      }),
      { manual: { ...control, value: "12-15-2026", error: "Enter a complete dollar amount, for example 1,250.50." } }
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain("Enter a complete dollar amount");
    expect(html).not.toContain("$12.00");
    expect(html).not.toContain("$0.00");
  });

  it("labels a server recalculation of an operator amount as manual", () => {
    const html = render({ kind: "unconfirmed", preview: preview(), manual: true });

    expect(html).toContain("Manual driver pay");
    expect(html).toContain("recalculated this Trip&#x27;s split from the amount you entered");
    expect(html).toContain("$1,320.00");
    expect(html).toContain("Confirm driver pay");
  });

  it("hides the entry for a state a manual amount cannot clear", () => {
    const html = render(
      blockedDriverPayView({
        status: 422,
        code: "trip_compensation_mileage_missing",
        message: "Complete segment mileage is required",
      })
    );

    expect(html).not.toContain("Manual driver pay for this Trip");
  });
});

describe("TripDriverPayPanel response validation (C-5)", () => {
  it("turns a 200 with missing driver-pay cents into a named state, not $0.00", () => {
    const body = preview() as unknown as Record<string, unknown>;
    const malformed = {
      ...body,
      calculation: {
        ...(body.calculation as Record<string, unknown>),
        driverPayCents: null,
      },
    };
    const parsed = parseTripCompensationPreviewResponse(malformed);

    expect(parsed.ok).toBe(false);

    const html = render(
      blockedDriverPayView({
        status: 200,
        code: "response_invalid",
        message: `The server's driver-pay response did not match the expected contract (${parsed.ok ? "" : parsed.issue}).`,
      })
    );

    expect(html).toContain("did not match the expected contract");
    expect(html).toContain("response_invalid");
    expect(html).toContain("calculation.driverPayCents");
    expect(html).not.toContain("$0.00");
    expect(html).not.toContain("Calculated driver pay");
  });

  it("accepts a well-formed body and tolerates an additive server field", () => {
    const parsed = parseTripCompensationPreviewResponse({
      ...preview(),
      somethingNewTheServerAdded: true,
    });

    expect(parsed.ok).toBe(true);
    expect(parsed.ok ? parsed.value.calculation.driverPayCents : null).toBe(132_000);
  });
});

describe("TripDriverPayPanel role mirror", () => {
  it("never draws confirm or void for a dispatcher, who may only read the preview", () => {
    const readable = render({ kind: "unconfirmed", preview: preview(), manual: false }, { role: "dispatcher" });
    const record = {
      id: "comp-1",
      status: "Confirmed" as const,
      driverPayCents: 132_000,
      confirmedAt: "2026-08-21T12:00:00.000Z",
    };
    const recorded = render(
      { kind: "recorded", preview: preview(record), record },
      { role: "dispatcher" }
    );

    for (const html of [readable, recorded]) {
      expect(html).not.toContain("Confirm driver pay");
      expect(html).not.toContain("Void driver pay");
      expect(html).toContain("limited to administrators and accountants");
    }
    expect(readable).toContain("$1,320.00");
  });

  it.each(["owner", "admin", "accountant"])("offers confirm to %s", (role) => {
    const html = render({ kind: "unconfirmed", preview: preview(), manual: false }, { role });

    expect(html).toContain("Confirm driver pay");
    expect(html).not.toContain("limited to administrators and accountants");
  });

  it.each(["dispatcher", "driver", "readonly", undefined])(
    "keeps write controls away from %s",
    (role) => {
      const html = render({ kind: "unconfirmed", preview: preview(), manual: false }, { role });

      expect(html).not.toContain("Confirm driver pay");
      expect(html).not.toContain("Void driver pay");
    }
  );
});
