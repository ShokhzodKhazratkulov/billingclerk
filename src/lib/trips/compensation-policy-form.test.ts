import { describe, expect, it } from "vitest";
import { tripCompensationPolicyRevisionSchema } from "./compensation-contract";
import {
  describeTripPolicyRate,
  EMPTY_TRIP_POLICY_FORM,
  groupTripPolicyRevisions,
  parseDriverSharePercent,
  parseTripPolicyForm,
  TRIP_POLICY_BASIS_FIELDS,
  tripPolicyRevisionState,
  type TripPolicyFormState,
} from "./compensation-policy-form";
import { COMPENSATION_BASES } from "./vocabulary";
import { toDayStringInTimeZone } from "../date-utils";
import { formatUSD } from "../money";
import { formatDriverShareBps } from "./compensation-view";
import type { TripCompensationPolicyView } from "./compensation-contract";

function form(patch: Partial<TripPolicyFormState> = {}): TripPolicyFormState {
  return { ...EMPTY_TRIP_POLICY_FORM, driverId: "driver-1", ...patch };
}

const EASTERN = "America/New_York";

/** Default the operator's zone so every non-date case reads unchanged. */
function parse(state: TripPolicyFormState, timeZone: string = EASTERN) {
  return parseTripPolicyForm(state, timeZone);
}

/** A filled-in form for each basis, using the fields that basis requires. */
const BASIS_FORM: Record<string, TripPolicyFormState> = {
  PercentGross: form({ basis: "PercentGross", percent: "27.5" }),
  FlatPerTrip: form({ basis: "FlatPerTrip", flat: "1,250.50" }),
  FlatPerLoad: form({ basis: "FlatPerLoad", flat: "300" }),
  PerVehicle: form({ basis: "PerVehicle", perVehicle: "125.25" }),
  PerMile: form({ basis: "PerMile", perMile: "0.62" }),
  PerStop: form({ basis: "PerStop", perStop: "45" }),
  Hybrid: form({ basis: "Hybrid", percent: "10", perStop: "45" }),
  Manual: form({ basis: "Manual" }),
};

describe("parseTripPolicyForm builds the real wire shape", () => {
  it.each(COMPENSATION_BASES)(
    "produces a %s payload the route's own zod schema accepts",
    (basis) => {
      const parsed = parse(BASIS_FORM[basis]);

      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      const wire = tripCompensationPolicyRevisionSchema.safeParse(parsed.payload);
      expect(wire.success).toBe(true);
      expect(parsed.payload.basis).toBe(basis);
    }
  );

  it("sends the driver share as integer basis points, not a percent", () => {
    const parsed = parse(BASIS_FORM.PercentGross);

    expect(parsed.ok && parsed.payload.percentBps).toBe(2_750);
    expect(parsed.ok && parsed.payload.flatCents).toBeUndefined();
  });

  it("sends money as integer cents, never a dollars float", () => {
    const parsed = parse(BASIS_FORM.FlatPerTrip);

    expect(parsed.ok && parsed.payload.flatCents).toBe(125_050);
  });

  it("omits every rate field the chosen basis forbids", () => {
    const parsed = parse(BASIS_FORM.PerMile);

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(Object.keys(parsed.payload).sort()).toEqual(["basis", "driverId", "perMileCents"]);
    expect(tripCompensationPolicyRevisionSchema.safeParse(parsed.payload).success).toBe(true);
  });

  it("keeps a Manual policy rate-free, exactly as the schema demands", () => {
    const parsed = parse(BASIS_FORM.Manual);

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(Object.keys(parsed.payload).sort()).toEqual(["basis", "driverId"]);
    expect(tripCompensationPolicyRevisionSchema.safeParse(parsed.payload).success).toBe(true);
  });

  it("sends an effective date as an ISO datetime the schema accepts", () => {
    const parsed = parse(
      form({ basis: "FlatPerTrip", flat: "300", effectiveDay: "2026-09-01" })
    );

    expect(parsed.ok && parsed.payload.effectiveFrom).toBe("2026-09-01T04:00:00.000Z");
    expect(
      parsed.ok && tripCompensationPolicyRevisionSchema.safeParse(parsed.payload).success
    ).toBe(true);
  });

  it("omits effectiveFrom entirely when the operator leaves the date empty", () => {
    const parsed = parse(BASIS_FORM.FlatPerTrip);

    expect(parsed.ok && "effectiveFrom" in parsed.payload).toBe(false);
  });

  it("mirrors the schema's own basis-to-field rules", () => {
    for (const basis of COMPENSATION_BASES) {
      const fields = TRIP_POLICY_BASIS_FIELDS[basis];
      if (basis === "Manual") expect(fields).toEqual([]);
      else expect(fields.length).toBeGreaterThan(0);
    }
  });
});

describe("the effective day starts in the OPERATOR's zone, not at UTC midnight", () => {
  function effectiveFrom(day: string, timeZone: string): string | undefined {
    const parsed = parse(form({ basis: "FlatPerTrip", flat: "300", effectiveDay: day }), timeZone);
    return parsed.ok ? parsed.payload.effectiveFrom : undefined;
  }

  it("starts a September 1 revision at Eastern midnight, not the evening before", () => {
    // UTC midnight would be 2026-08-31T20:00 EDT — every Trip completed that
    // evening would pay the NEW rate a day early, and the PRIOR revision would
    // be closed at that same early instant.
    expect(effectiveFrom("2026-09-01", EASTERN)).toBe("2026-09-01T04:00:00.000Z");
  });

  it("resolves each boundary's own DST offset", () => {
    expect(effectiveFrom("2026-01-15", EASTERN)).toBe("2026-01-15T05:00:00.000Z");
    expect(effectiveFrom("2026-07-15", EASTERN)).toBe("2026-07-15T04:00:00.000Z");
    expect(effectiveFrom("2026-09-01", "UTC")).toBe("2026-09-01T00:00:00.000Z");
    expect(effectiveFrom("2026-09-01", "Asia/Tashkent")).toBe("2026-08-31T19:00:00.000Z");
  });

  it("round-trips: the instant sent back lands on the day the operator picked", () => {
    for (const day of ["2026-01-15", "2026-07-15", "2026-09-01"]) {
      const iso = effectiveFrom(day, EASTERN);

      expect(iso).toBeDefined();
      expect(toDayStringInTimeZone(new Date(iso as string), EASTERN)).toBe(day);
    }
  });

  it("does not put TODAY's selection hours into the past", () => {
    const now = new Date();
    const today = toDayStringInTimeZone(now, EASTERN);
    const iso = effectiveFrom(today, EASTERN);

    expect(iso).toBeDefined();
    const chosen = new Date(iso as string).getTime();
    // The old UTC-midnight reading; for any western zone it is EARLIER, which
    // is what pushed a same-day pick behind the server's floor check.
    const utcMidnight = Date.parse(`${today}T00:00:00.000Z`);
    expect(chosen).toBeGreaterThan(utcMidnight);
    expect(chosen).toBeLessThanOrEqual(now.getTime());
    expect(toDayStringInTimeZone(new Date(chosen), EASTERN)).toBe(today);
  });

  it("refuses an unusable zone instead of falling back to the host clock", () => {
    const parsed = parse(
      form({ basis: "FlatPerTrip", flat: "300", effectiveDay: "2026-09-01" }),
      "Not/AZone"
    );

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.field).toBe("effectiveDay");
  });
});

describe("parseTripPolicyForm refuses partial money rather than rescuing a prefix", () => {
  it.each([
    ["12-15", "flat"],
    ["1200 USD", "flat"],
    ["$1,2 50", "flat"],
    ["", "flat"],
  ])("refuses %s without producing a payload", (raw) => {
    const parsed = parse(form({ basis: "FlatPerTrip", flat: raw }));

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.field).toBe("flat");
    expect(parsed.message.length).toBeGreaterThan(0);
  });

  it("names the exact partial-parse refusal instead of storing $12.00", () => {
    const parsed = parse(form({ basis: "PerVehicle", perVehicle: "12-15-2026" }));

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.message).toBe("Enter a complete dollar amount, for example 1,250.50.");
  });

  it("refuses a driver-less revision before any money is read", () => {
    const parsed = parse({ ...EMPTY_TRIP_POLICY_FORM, flat: "12-15" });

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.field).toBe("driverId");
  });

  it("refuses a Hybrid revision with no component at all", () => {
    const parsed = parse(form({ basis: "Hybrid" }));

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.message).toBe("A Hybrid policy needs at least one pay component.");
  });

  it("refuses an impossible calendar day", () => {
    const parsed = parse(
      form({ basis: "FlatPerTrip", flat: "300", effectiveDay: "2026-02-30" })
    );

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.field).toBe("effectiveDay");
  });
});

describe("parseDriverSharePercent", () => {
  it.each([
    ["27.5", 2_750],
    ["100", 10_000],
    ["0", 0],
    ["12.34", 1_234],
    ["27.5%", 2_750],
  ])("reads %s as %i basis points", (raw, expected) => {
    const parsed = parseDriverSharePercent(raw);

    expect(parsed.ok && parsed.percentBps).toBe(expected);
  });

  it.each(["", "27.5.5", "27-30", "abc", "27%%", ".5"])(
    "refuses the incomplete percent %s",
    (raw) => {
      expect(parseDriverSharePercent(raw).ok).toBe(false);
    }
  );

  it("refuses a share above 100%, which the DB check would reject anyway", () => {
    const parsed = parseDriverSharePercent("101");

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.message).toBe("The driver's share must be between 0% and 100%.");
  });
});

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
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    effectiveTo: null,
    ...patch,
  };
}

describe("revision state mirrors the server's own resolution window", () => {
  const asOf = new Date("2026-08-25T12:00:00.000Z");

  it("calls an open, already-started revision in force", () => {
    expect(tripPolicyRevisionState(policy(), asOf)).toBe("active");
  });

  it("calls a future-dated revision scheduled, never in force", () => {
    expect(
      tripPolicyRevisionState(policy({ effectiveFrom: "2026-09-01T00:00:00.000Z" }), asOf)
    ).toBe("scheduled");
  });

  it("calls a closed window ended, including one closed exactly now", () => {
    expect(
      tripPolicyRevisionState(policy({ effectiveTo: "2026-08-01T00:00:00.000Z" }), asOf)
    ).toBe("ended");
    expect(
      tripPolicyRevisionState(policy({ effectiveTo: asOf.toISOString() }), asOf)
    ).toBe("ended");
  });

  it("keeps a window that closes later in force, matching effectiveTo > asOf", () => {
    expect(
      tripPolicyRevisionState(policy({ effectiveTo: "2026-12-01T00:00:00.000Z" }), asOf)
    ).toBe("active");
  });

  it("groups revisions per driver, newest first, naming the one in force", () => {
    const groups = groupTripPolicyRevisions(
      [
        policy({ id: "old", effectiveFrom: "2026-01-01T00:00:00.000Z", effectiveTo: "2026-06-01T00:00:00.000Z" }),
        policy({ id: "current", effectiveFrom: "2026-06-01T00:00:00.000Z" }),
        policy({ id: "other", driverId: "driver-2", driverName: "Alisher", basis: "PerMile", percentBps: null, perMileCents: 62 }),
      ],
      asOf
    );

    expect(groups.map((group) => group.driverName)).toEqual(["Alisher", "Ravshan"]);
    const ravshan = groups[1];
    expect(ravshan.revisions.map(({ policy: row }) => row.id)).toEqual(["current", "old"]);
    expect(ravshan.activePolicyId).toBe("current");
    expect(ravshan.revisions[1].state).toBe("ended");
  });
});

describe("describeTripPolicyRate", () => {
  it("renders only the rates the server actually sent", () => {
    expect(describeTripPolicyRate(policy(), formatUSD, formatDriverShareBps)).toBe(
      "27.50% of gross"
    );
    expect(
      describeTripPolicyRate(
        policy({ basis: "PerMile", percentBps: null, perMileCents: 62 }),
        formatUSD,
        formatDriverShareBps
      )
    ).toBe("$0.62 per mile");
    expect(
      describeTripPolicyRate(
        policy({ basis: "FlatPerLoad", percentBps: null, flatCents: 30_000 }),
        formatUSD,
        formatDriverShareBps
      )
    ).toBe("$300.00 per load");
  });

  it("never renders a missing rate as $0.00", () => {
    const sentence = describeTripPolicyRate(
      policy({ basis: "PerStop", percentBps: null }),
      formatUSD,
      formatDriverShareBps
    );

    expect(sentence).toBe("No rate recorded on this revision");
    expect(sentence).not.toContain("$0.00");
  });

  it("says what a Manual policy actually does", () => {
    expect(
      describeTripPolicyRate(
        policy({ basis: "Manual", percentBps: null }),
        formatUSD,
        formatDriverShareBps
      )
    ).toBe("Amount entered at closeout");
  });
});
