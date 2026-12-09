import { describe, expect, it } from "vitest";
import {
  evaluateTripCandidateForm,
  tripCandidateFormSummary,
  tripCandidateIssueFor,
  type TripCandidateFormValues,
} from "./candidate-form";
import type { TripLocationSelection } from "./location-search-contract";

function place(
  storage: "permanent" | "temporary",
  name: string,
  permanent: TripLocationSelection["permanent"] =
    storage === "permanent" ? "ok" : "no_address"
): TripLocationSelection {
  return {
    name,
    address: storage === "permanent" ? `100 Main St, ${name}` : null,
    city: name.split(",")[0] ?? null,
    state: "TX",
    postalCode: null,
    locationType: storage === "permanent" ? "address" : "place",
    latitude: 31.5,
    longitude: -97.1,
    storage,
    receipt: `${storage}-${name}-receipt`,
    permanent,
  };
}

function values(overrides: Partial<TripCandidateFormValues> = {}): TripCandidateFormValues {
  return {
    label: "Central Dispatch · Waco to Tyler",
    reference: "",
    notes: "",
    pickup: place("permanent", "Waco, Texas"),
    delivery: place("permanent", "Tyler, Texas"),
    vehicleCount: "2",
    gross: "950",
    ...overrides,
  };
}

describe("Trip candidate form evaluation", () => {
  it("produces the exact wire draft for the live UAT input instead of a silent no-op", () => {
    const result = evaluateTripCandidateForm(values());
    expect(result).toEqual({
      ok: true,
      draft: {
        label: "Central Dispatch · Waco to Tyler",
        reference: null,
        notes: null,
        pickupReceipt: "permanent-Waco, Texas-receipt",
        deliveryReceipt: "permanent-Tyler, Texas-receipt",
        capacityUnits: 2,
        provisionalGrossCents: 95_000,
      },
    });
  });

  it("explains a temporary city/POI selection on BOTH endpoints instead of refusing in silence", () => {
    const result = evaluateTripCandidateForm(values({
      pickup: place("temporary", "Waco, Texas"),
      delivery: place("temporary", "Tyler, Texas"),
    }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map((issue) => issue.field)).toEqual([
      "trip-candidate-pickup",
      "trip-candidate-delivery",
    ]);
    for (const issue of result.issues) {
      expect(issue.message).toContain("temporary planning only");
      expect(issue.message).toContain("full street address");
    }
    expect(tripCandidateFormSummary(result.issues))
      .toBe("This candidate can’t be saved yet — 2 fields need attention.");
  });

  it("explains a temporary selection by its ACTUAL cause, not one guessed cause", () => {
    const cases = [
      ["not_confirmed", "could not confirm this exact pickup address"],
      ["provider_unreadable", "could not confirm this exact pickup address"],
      ["address_too_long", "address too long for Haulspan to store durably"],
      // No advisory at all: a selection rebuilt from a stored candidate.
      ["absent", "Search this stop again and select a full street address."],
    ] as const;
    for (const [advisory, expected] of cases) {
      const pickup = place("temporary", "1215 E Airport Fwy");
      if (advisory === "absent") delete pickup.permanent;
      else pickup.permanent = advisory;
      const result = evaluateTripCandidateForm(values({ pickup }));
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      const message = tripCandidateIssueFor(result.issues, "trip-candidate-pickup");
      expect(message).toContain(expected);
      // None of these causes is a city/POI selection, so none may say so.
      expect(message).not.toContain("point of interest");
    }
  });

  it("names an unselected endpoint rather than leaving the click unanswered", () => {
    const result = evaluateTripCandidateForm(values({ pickup: null }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(tripCandidateIssueFor(result.issues, "trip-candidate-pickup"))
      .toContain("Pickup is required.");
    expect(tripCandidateFormSummary(result.issues))
      .toBe("This candidate can’t be saved yet — 1 field needs attention.");
  });

  it("orders issues so the first one is the field that gets focus", () => {
    const result = evaluateTripCandidateForm(values({
      label: "  ",
      pickup: place("temporary", "Waco, Texas"),
      vehicleCount: "0",
      gross: "12.3.4",
    }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map((issue) => issue.field)).toEqual([
      "trip-candidate-label",
      "trip-candidate-pickup",
      "trip-candidate-vehicles",
      "trip-candidate-gross",
    ]);
  });

  it("keeps money at the integer-cent boundary and refuses partial amounts", () => {
    expect(evaluateTripCandidateForm(values({ gross: "$1,250.50" })))
      .toMatchObject({ ok: true, draft: { provisionalGrossCents: 125_050 } });
    expect(evaluateTripCandidateForm(values({ gross: "   " })))
      .toMatchObject({ ok: true, draft: { provisionalGrossCents: null } });
    const partial = evaluateTripCandidateForm(values({ gross: "950 or best" }));
    expect(partial.ok).toBe(false);
    if (partial.ok) return;
    expect(tripCandidateIssueFor(partial.issues, "trip-candidate-gross"))
      .toBe("Enter a complete dollar amount or leave it blank.");
  });

  it("refuses money above the storable ceiling on the client, not only at the API", () => {
    const result = evaluateTripCandidateForm(values({ gross: "21474836.48" }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(tripCandidateIssueFor(result.issues, "trip-candidate-gross"))
      .toBe("Provisional gross revenue is larger than Haulspan can store.");
    expect(evaluateTripCandidateForm(values({ gross: "21474836.47" })))
      .toMatchObject({ ok: true, draft: { provisionalGrossCents: 2_147_483_647 } });
  });

  it("bounds trailer spots, name, reference, and notes with readable messages", () => {
    for (const vehicleCount of ["0", "13", "2.5", ""]) {
      const result = evaluateTripCandidateForm(values({ vehicleCount }));
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(tripCandidateIssueFor(result.issues, "trip-candidate-vehicles"))
        .toBe("Enter 1–12 trailer spots.");
    }
    const overlong = evaluateTripCandidateForm(values({
      label: "L".repeat(121),
      reference: "R".repeat(192),
      notes: "N".repeat(2_001),
    }));
    expect(overlong.ok).toBe(false);
    if (overlong.ok) return;
    expect(overlong.issues.map((issue) => issue.field)).toEqual([
      "trip-candidate-label",
      "trip-candidate-reference",
      "trip-candidate-notes",
    ]);
    expect(tripCandidateIssueFor(overlong.issues, "trip-candidate-notes"))
      .toBe("Planning notes must be 2,000 characters or fewer.");
  });

  it("trims optional text to null so the strict contracts accept it", () => {
    expect(evaluateTripCandidateForm(values({ reference: "  ", notes: "  " })))
      .toMatchObject({ ok: true, draft: { reference: null, notes: null } });
    expect(evaluateTripCandidateForm(values({ reference: " CD-9 ", notes: " call Ann " })))
      .toMatchObject({ ok: true, draft: { reference: "CD-9", notes: "call Ann" } });
  });
});
