import { readFileSync } from "node:fs";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { TripCompensationPreview } from "@/lib/trips/compensation-contract";
import {
  IDLE_TRIP_CLOSEOUT_PAY,
  type TripCloseoutPayState,
} from "@/lib/trips/closeout-pay";
import {
  TripCloseoutPayArm,
  TripCloseoutPayNotice,
  type TripCloseoutPayArmProps,
} from "./trip-closeout-pay-panel";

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

function renderNotice(patch: Partial<TripCloseoutPayState>): string {
  return renderToStaticMarkup(
    React.createElement(TripCloseoutPayNotice, {
      state: { ...IDLE_TRIP_CLOSEOUT_PAY, ...patch },
      tripNumber: "TRIP-1001",
      pending: false,
      onConfirm: () => undefined,
      onDismiss: () => undefined,
    })
  );
}

function renderArm(patch: Partial<TripCloseoutPayArmProps> = {}): string {
  return renderToStaticMarkup(
    React.createElement(TripCloseoutPayArm, {
      armed: true,
      manualDollars: "",
      manualError: null,
      disabled: false,
      onArmedChange: () => undefined,
      onManualDollarsChange: () => undefined,
      ...patch,
    })
  );
}

describe("TripCloseoutPayNotice after a successful completion", () => {
  it("renders BOTH truths when the pay step is refused after the Trip completed", () => {
    const html = renderNotice({
      phase: "failed",
      completed: true,
      failedStep: "confirm",
      failure: {
        status: 422,
        code: "trip_compensation_manual_pay_missing",
        message: "Manual driver pay is required for a Manual policy.",
      },
    });

    // The completion, stated on its own and not walked back.
    expect(html).toContain("Office closeout succeeded: this Trip is Completed.");
    expect(html).toContain("Nothing in the pay step below can undo that.");
    // The pay refusal, verbatim, with its code.
    expect(html).toContain("The Trip is completed. Driver pay was NOT recorded.");
    expect(html).toContain("Manual driver pay is required for a Manual policy.");
    expect(html).toContain("trip_compensation_manual_pay_missing");
    expect(html).toContain("Financial tab");
    // No amount was returned, so none is drawn.
    expect(html).not.toContain("$0.00");
    expect(html).not.toContain("Record driver pay</");
  });

  it("draws nothing at all before the completion POST has run", () => {
    expect(renderNotice({})).toBe("");
    expect(renderNotice({ phase: "armed" })).toBe("");
  });

  it("shows the server's amount with an explicit confirm control", () => {
    const html = renderNotice({ phase: "review", completed: true, preview: preview() });

    expect(html).toContain("Review the calculated driver pay");
    expect(html).toContain("$1,320.00");
    expect(html).toContain("Record driver pay");
    expect(html).toContain("Not now");
    expect(html).toContain("Office closeout succeeded");
  });

  it("warns about an existing record rather than promising a second one", () => {
    const html = renderNotice({
      phase: "review",
      completed: true,
      preview: preview({
        id: "comp-1",
        status: "Confirmed",
        driverPayCents: 132_000,
        confirmedAt: "2026-08-25T16:00:00.000Z",
      }),
    });

    expect(html).toContain("already holds a Confirmed pay record");
    expect(html).toContain("Void the existing record from the Financial tab first.");
  });

  it.each(["Draft", "Confirmed"] as const)(
    "offers no confirm control over an existing %s record, which would only 409",
    (status) => {
      const html = renderNotice({
        phase: "review",
        completed: true,
        preview: preview({
          id: "comp-1",
          status,
          driverPayCents: 132_000,
          confirmedAt: status === "Confirmed" ? "2026-08-25T16:00:00.000Z" : null,
        }),
      });

      expect(html).not.toContain("Record driver pay");
      expect(html).not.toContain("Not now");
      expect(html).toContain("Close");
      expect(html).toContain("already holds a");
    }
  );

  it("still offers the confirm when the Trip's pay slot is free", () => {
    const html = renderNotice({ phase: "review", completed: true, preview: preview() });

    expect(html).toContain("Record driver pay");
  });

  it("reports a recorded amount and keeps the completion truth beside it", () => {
    const html = renderNotice({ phase: "recorded", completed: true, preview: preview() });

    expect(html).toContain("Driver pay recorded for this Trip");
    expect(html).toContain("$1,320.00");
    expect(html).toContain("Office closeout succeeded");
    expect(html).not.toContain("Record driver pay");
  });

  it("never paints $0.00 while a step is still in flight", () => {
    for (const phase of ["calculating", "recording"] as const) {
      const html = renderNotice({ phase, completed: true });

      expect(html).not.toContain("$0.00");
      expect(html).toContain("Office closeout succeeded");
    }
  });
});

describe("TripCloseoutPayArm", () => {
  it("presents the pay step as optional and separate from closeout", () => {
    const html = renderArm({ armed: false });

    expect(html).toContain("Record driver pay right after closeout");
    expect(html).toContain("Closeout completes first");
    expect(html).not.toContain("Manual driver pay (optional");
  });

  it("offers the manual amount only once the step is armed", () => {
    const html = renderArm({ manualDollars: "1,250.50" });

    expect(html).toContain("Manual driver pay (optional");
    expect(html).toContain('value="1,250.50"');
    expect(html).toContain("Leave empty to use the pay policy");
  });

  it("renders a refused amount verbatim and never as an amount", () => {
    const html = renderArm({
      manualDollars: "12-15-2026",
      manualError: "Enter a complete dollar amount, for example 1,250.50.",
    });

    expect(html).toContain('role="alert"');
    expect(html).toContain("Enter a complete dollar amount");
    expect(html).not.toContain("$12.00");
    expect(html).not.toContain("$0.00");
  });
});

describe("Closeout pay orchestration contract", () => {
  const actions = readFileSync(
    new URL("./trip-lifecycle-actions.tsx", import.meta.url),
    "utf8"
  );
  const hook = readFileSync(
    new URL("../../lib/hooks/use-trip-closeout-pay.ts", import.meta.url),
    "utf8"
  );

  it("validates the operator's dollars BEFORE the completion POST", () => {
    const submit = actions.slice(actions.indexOf('mode === "complete"'));

    expect(submit.indexOf("closeoutPay.prepare()")).toBeLessThan(
      submit.indexOf("complete.mutate")
    );
    expect(submit).toContain("if (prepared && !prepared.ok) return;");
  });

  it("starts the pay step only from the completion's own onSuccess", () => {
    expect(actions).toContain("if (prepared?.ok) closeoutPay.start(prepared.manualCents);");
  });

  it("adds no new server route — it drives the two existing compensation POSTs", () => {
    expect(hook).toContain("useTripCompensationPreview");
    expect(hook).toContain("useConfirmTripCompensation");
    expect(hook).not.toContain("fetch(");
    expect(hook).not.toContain("requestJson");
  });

  it("converts operator dollars through the one shared money edge", () => {
    expect(hook).toContain("parseManualDriverPayDollars");
    expect(hook).not.toContain("parseFloat");
    expect(hook).not.toContain("toCents(");
  });

  it("never clears the completion fact when a pay step fails", () => {
    for (const failure of hook.split("phase: \"failed\"").slice(1)) {
      expect(failure.slice(0, 200)).not.toContain("completed: false");
    }
    expect(hook).toContain("...current,");
  });
});
