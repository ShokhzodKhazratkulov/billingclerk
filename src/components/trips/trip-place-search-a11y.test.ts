import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { tripLocationSuggestionLabel } from "@/lib/trips/location-search-contract";

const source = readFileSync(
  new URL("./trip-place-search-field.tsx", import.meta.url),
  "utf8"
);

/**
 * The live defect (HS-3): the only elements with `role="option"` in the place
 * combobox were rc-select's three HIDDEN virtual-mode divs, whose text content
 * is the option VALUE — a raw base64 Mapbox id such as
 * `dXJuOm1ieHBsYzpBY1U2` — while the visible, human-readable rows carried no
 * option role at all. A screen-reader user heard base64.
 *
 * rc-select's popup is portal + effect driven, so it cannot be server-rendered
 * here; the guard is split into the pure accessible-name authority (asserted
 * behaviourally) and the two wiring facts that make the visible row the option.
 */
describe("Trip place suggestion accessible names", () => {
  it("names a suggestion by place and address, never by provider id", () => {
    const suggestion = {
      mapboxId: "dXJuOm1ieHBsYzpBY1U2",
      name: "Manheim Dallas",
      description: "5300 E Interstate 20, Dallas, Texas 75150, United States",
    };

    const label = tripLocationSuggestionLabel(suggestion);

    expect(label).toBe(
      "Manheim Dallas, 5300 E Interstate 20, Dallas, Texas 75150, United States"
    );
    expect(label).not.toContain(suggestion.mapboxId);
    expect(label).not.toMatch(/urn:|^[A-Za-z0-9+/=]{16,}$/);
  });

  it("never produces an empty accessible name", () => {
    expect(tripLocationSuggestionLabel({ name: "  ", description: "Dallas, TX" }))
      .toBe("Dallas, TX");
    expect(tripLocationSuggestionLabel({ name: "Dallas yard", description: "  " }))
      .toBe("Dallas yard");
    expect(tripLocationSuggestionLabel({ name: "Dallas", description: "Dallas" }))
      .toBe("Dallas");
    expect(tripLocationSuggestionLabel({ name: "", description: "" }))
      .toBe("Unnamed place");
  });

  it("makes each visible suggestion row the option, with the place as its name", () => {
    // virtual={false} is load-bearing: in rc-select's virtual mode the visible
    // rows get no aria props at all (OptionList passes `!virtual ? ... : {}`).
    expect(source).toContain("virtual={false}");
    expect(source).toContain("tripLocationSuggestionLabel(suggestion)");
    expect(source).toContain('"aria-label": accessibleName');
    expect(source).toContain("title: accessibleName");
  });
});
