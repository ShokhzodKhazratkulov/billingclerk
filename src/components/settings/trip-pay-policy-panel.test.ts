import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { resolveSelectValue } from "@/components/kit/select";
import type { TripCompensationPolicyView } from "@/lib/trips/compensation-contract";
import {
  EMPTY_TRIP_POLICY_FORM,
  groupTripPolicyRevisions,
} from "@/lib/trips/compensation-policy-form";
import {
  TripPayPolicyPanel,
  type TripPayPolicyPanelProps,
} from "./trip-pay-policy-panel";

const AS_OF = new Date("2026-08-25T12:00:00.000Z");

function policy(patch: Partial<TripCompensationPolicyView> = {}): TripCompensationPolicyView {
  return {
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
    effectiveFrom: "2026-06-01T00:00:00.000Z",
    effectiveTo: null,
    ...patch,
  };
}

function props(overrides: Partial<TripPayPolicyPanelProps> = {}): TripPayPolicyPanelProps {
  return {
    role: "admin",
    loading: false,
    groups: groupTripPolicyRevisions([policy()], AS_OF),
    readFailure: null,
    writeFailure: null,
    drivers: [{ id: "driver-1", name: "Ravshan" }],
    form: EMPTY_TRIP_POLICY_FORM,
    formError: null,
    formOpen: false,
    pending: false,
    endTarget: null,
    onFormOpenChange: () => undefined,
    onFormChange: () => undefined,
    onSubmit: () => undefined,
    onEndRequest: () => undefined,
    onEndCancel: () => undefined,
    onEndConfirm: () => undefined,
    ...overrides,
  };
}

function render(overrides: Partial<TripPayPolicyPanelProps> = {}): string {
  return renderToStaticMarkup(React.createElement(TripPayPolicyPanel, props(overrides)));
}

describe("TripPayPolicyPanel role mirror", () => {
  it.each(["dispatcher", "accountant", "driver", "readonly", undefined])(
    "never draws a policy write control for %s",
    (role) => {
      const html = render({
        role,
        groups: groupTripPolicyRevisions([policy()], AS_OF),
        formOpen: true,
      });

      expect(html).not.toContain("New pay policy revision");
      expect(html).not.toContain("Save revision");
      expect(html).not.toContain("End Ravshan&#x27;s policy");
      expect(html).not.toContain("End this pay policy");
      expect(html).toContain("limited to owners and administrators");
    }
  );

  it.each(["owner", "admin"])("offers create and end to %s", (role) => {
    const html = render({ role });

    expect(html).toContain("New pay policy revision");
    expect(html).toContain("End Ravshan&#x27;s policy");
    expect(html).not.toContain("limited to owners and administrators");
  });

  it("hides the End control when no revision is currently in force", () => {
    const html = render({
      groups: groupTripPolicyRevisions(
        [policy({ effectiveTo: "2026-07-01T00:00:00.000Z" })],
        AS_OF
      ),
    });

    expect(html).toContain("Ended");
    expect(html).not.toContain("End Ravshan&#x27;s policy");
  });
});

describe("TripPayPolicyPanel revision history", () => {
  it("names who, what, and when for each revision", () => {
    const html = render({
      groups: groupTripPolicyRevisions(
        [
          policy({ id: "old", effectiveFrom: "2026-01-01T00:00:00.000Z", effectiveTo: "2026-06-01T00:00:00.000Z" }),
          policy({ id: "current" }),
        ],
        AS_OF
      ),
    });

    expect(html).toContain("Ravshan");
    expect(html).toContain("Percent of Trip gross");
    expect(html).toContain("27.50% of gross");
    expect(html).toContain("In force");
    expect(html).toContain("Ended");
    expect(html).toContain("2 revisions");
    expect(html).not.toContain("$0.00");
  });

  it("calls a future-dated revision scheduled instead of in force", () => {
    const html = render({
      groups: groupTripPolicyRevisions(
        [policy({ effectiveFrom: "2026-12-01T00:00:00.000Z" })],
        AS_OF
      ),
    });

    expect(html).toContain("Scheduled");
    expect(html).not.toContain("In force");
  });

  it("renders per-mile cents as money, never as a bare number", () => {
    const html = render({
      groups: groupTripPolicyRevisions(
        [policy({ basis: "PerMile", percentBps: null, perMileCents: 62 })],
        AS_OF
      ),
    });

    expect(html).toContain("$0.62 per mile");
    expect(html).toContain("Per recorded mile");
  });

  it("explains the empty state with the refusal code it causes", () => {
    const html = render({ groups: [] });

    expect(html).toContain("No Trip pay policy exists yet");
    expect(html).toContain("trip_compensation_policy_not_found");
    expect(html).not.toContain("$0.00");
  });
});

describe("TripPayPolicyPanel refusals", () => {
  it("renders a read refusal with the server's verbatim message and code", () => {
    const html = render({
      groups: [],
      readFailure: {
        status: 403,
        code: "TRIP_OPERATIONS_DISABLED",
        message: "Trip Operations is disabled for this organization.",
      },
    });

    expect(html).toContain("Trip pay policies could not be loaded");
    expect(html).toContain("Trip Operations is disabled for this organization.");
    expect(html).toContain("TRIP_OPERATIONS_DISABLED");
    expect(html).not.toContain("No Trip pay policy exists yet");
  });

  it("renders a write refusal with the server's verbatim message and code", () => {
    const html = render({
      writeFailure: {
        status: 409,
        code: "policy_window_invalid",
        message: "The new policy cannot start before 2026-06-01T00:00:00.000Z.",
      },
    });

    expect(html).toContain("The last pay policy change was refused");
    expect(html).toContain("The new policy cannot start before 2026-06-01T00:00:00.000Z.");
    expect(html).toContain("policy_window_invalid");
  });

  it("falls back to the HTTP status when the server sent no code", () => {
    const html = render({
      writeFailure: { status: 500, code: null, message: "Something went wrong." },
    });

    expect(html).toContain("Something went wrong.");
    expect(html).toContain("http_500");
  });
});

describe("TripPayPolicyPanel revision form", () => {
  it("shows only the rate fields the chosen basis uses", () => {
    const html = render({
      formOpen: true,
      form: { ...EMPTY_TRIP_POLICY_FORM, basis: "PerMile" },
    });

    expect(html).toContain("Rate per mile");
    expect(html).not.toContain("Driver share of gross");
    expect(html).not.toContain("Flat amount");
  });

  it("asks for no rate at all on a Manual policy and says why", () => {
    const html = render({
      formOpen: true,
      form: { ...EMPTY_TRIP_POLICY_FORM, basis: "Manual" },
    });

    expect(html).toContain("No computable rate");
    expect(html).not.toContain("Rate per mile");
    expect(html).not.toContain("Flat amount");
  });

  it("renders a refused entry verbatim without turning it into an amount", () => {
    const html = render({
      formOpen: true,
      form: { ...EMPTY_TRIP_POLICY_FORM, basis: "FlatPerTrip", flat: "12-15-2026" },
      formError: {
        field: "flat",
        message: "Enter a complete dollar amount, for example 1,250.50.",
      },
    });

    expect(html).toContain('role="alert"');
    expect(html).toContain("Enter a complete dollar amount");
    expect(html).toContain('value="12-15-2026"');
    expect(html).not.toContain("$12.00");
    expect(html).not.toContain("$0.00");
  });

  it("names the retroactive consequence of a backdated effective date", () => {
    const html = render({ formOpen: true });

    expect(html).toContain("A past date reprices work already done");
    expect(html).toContain("whose pay is not yet confirmed");
    expect(html).toContain("Pay already confirmed keeps the amount it stored.");
    expect(html).toContain("read in your own time zone");
  });

  it("marks the driver the form patch chose as the trigger's value", () => {
    // Mirrors trip-pay-policies-card.tsx's reducer: setForm(current => ({...current, ...patch})).
    const patched = { ...EMPTY_TRIP_POLICY_FORM, ...{ driverId: "driver-2" } };
    const html = render({
      formOpen: true,
      form: patched,
      drivers: [
        { id: "driver-1", name: "Ravshan" },
        { id: "driver-2", name: "Elena Torres" },
      ],
    });

    expect(html).toContain("ant-select-content-has-value");
    expect(html).toContain('title="Elena Torres"');
    expect(html).not.toContain("Choose a driver");
  });

  it("shows the placeholder again once the form is back to empty", () => {
    const html = render({ formOpen: true });

    expect(html).toContain("Choose a driver");
  });

  it("states the consequence before ending a policy in force", () => {
    const html = render({
      endTarget: { driverId: "driver-1", driverName: "Ravshan" },
    });

    expect(html).toContain("End the policy in force for Ravshan?");
    expect(html).toContain("End this pay policy");
    expect(html).toContain("Keep it");
    expect(html).toContain("Already-confirmed pay is untouched.");
  });
});

/**
 * D-2026-0825-16. The revision form shipped with a driver Select whose value
 * was `form.driverId || undefined` INSIDE a wrapping `<label>`. Measured in a
 * real DOM (react-dom/client + jsdom): the pick commits, but once the form is
 * reset — which both a successful save and Cancel do — the kit Select falls
 * back to its internal state and the trigger keeps displaying the previous
 * driver while `form.driverId` is "". These guards pin the composition,
 * because this suite renders markup and can never observe that transition.
 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** `value={x || undefined}` — the rc-select controlled/uncontrolled trap. */
function undefinedValueProps(source: string): string[] {
  return [...stripComments(source).matchAll(/value=\{[^}]*\|\|\s*undefined\s*\}/g)].map(
    (match) => match[0]
  );
}

/** `<label>…<Select…>…</label>` — a composite combobox is not labelable. */
function labelWrappedSelects(source: string): string[] {
  const stripped = stripComments(source);
  const found: string[] = [];
  const openings = /<label\b/g;
  let opening: RegExpExecArray | null;
  while ((opening = openings.exec(stripped)) !== null) {
    const close = stripped.indexOf("</label>", opening.index);
    const block = close === -1 ? stripped.slice(opening.index) : stripped.slice(opening.index, close);
    if (/<Select\b/.test(block)) found.push(block.slice(0, 120));
  }
  return found;
}

const PANEL_SOURCE = readFileSync(
  resolve(process.cwd(), "src/components/settings/trip-pay-policy-panel.tsx"),
  "utf8"
);

describe("TripPayPolicyPanel field composition contract", () => {
  it("never hands a kit control `x || undefined` as its value", () => {
    expect(undefinedValueProps(PANEL_SOURCE)).toEqual([]);
  });

  it("never wraps a Select in a <label> element", () => {
    expect(labelWrappedSelects(PANEL_SOURCE)).toEqual([]);
  });

  it("both guards actually read the code they claim to read", () => {
    // Teeth check: the exact shipped shapes must still be detected, including
    // when the file "documents" them in a comment (comments are stripped).
    const violation = [
      "/* value={form.driverId || undefined} inside a <label><Select> */",
      '<label htmlFor="x">',
      "  Driver",
      "  <Select value={form.driverId || undefined}>",
      "    <SelectTrigger />",
      "  </Select>",
      "</label>",
    ].join("\n");

    expect(undefinedValueProps(violation)).toHaveLength(1);
    expect(labelWrappedSelects(violation)).toHaveLength(1);
    expect(undefinedValueProps("<Select value={form.driverId || null}>")).toEqual([]);
    expect(labelWrappedSelects('<label htmlFor="x">Flat<Input /></label>')).toEqual([]);
  });

  it("still uses real <label> elements for the native inputs", () => {
    const html = render({
      formOpen: true,
      form: { ...EMPTY_TRIP_POLICY_FORM, basis: "FlatPerTrip" },
    });
    const labels = [...html.matchAll(/<label\b[\s\S]*?<\/label>/g)].map((match) => match[0]);

    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      expect(label).not.toContain("ant-select");
    }
  });
});

describe("kit Select controlled-empty contract", () => {
  it("treats null as controlled-empty and only undefined as uncontrolled", () => {
    // The reset case: the form went back to "", so the trigger must clear
    // rather than keep showing the driver the operator picked before.
    expect(resolveSelectValue(null, "driver-elena")).toBeUndefined();
    expect(resolveSelectValue(undefined, "driver-elena")).toBe("driver-elena");
    expect(resolveSelectValue("driver-marcus", "driver-elena")).toBe("driver-marcus");
    expect(resolveSelectValue(undefined, undefined)).toBeUndefined();
  });
});
