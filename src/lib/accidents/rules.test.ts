import { describe, expect, it } from "vitest";
import {
  conditionContradictsCounts,
  dotRecordability,
  isDotRecordable,
  minimumCountsForCondition,
  postAccidentTestEligibility,
  postAccidentTestRequiredByRule,
} from "./rules";

describe("accident rules", () => {
  const drugRuleRows = [
    [0, 0, false, false, false],
    [0, 0, false, true, false],
    [0, 0, true, false, false],
    [0, 0, true, true, true],
    [0, 1, false, false, false],
    [0, 1, false, true, true],
    [0, 1, true, false, false],
    [0, 1, true, true, true],
    [1, 0, false, false, true],
    [1, 0, false, true, true],
    [1, 0, true, false, true],
    [1, 0, true, true, true],
    [1, 1, false, false, true],
    [1, 1, false, true, true],
    [1, 1, true, false, true],
    [1, 1, true, true, true],
  ] as const;

  it.each(drugRuleRows)(
    "§382.303 fatalities=%i injuries=%i tow=%s qualifying citation=%s => %s",
    (fatalities, injuries, towAway, qualifyingCitation, expected) => {
      expect(
        postAccidentTestRequiredByRule({
          driverNameSnapshot: "Driver One",
          driverCondition: "NoInjuries",
          fatalities,
          injuries,
          towAway,
          driverReceivedMovingTrafficCitationWithin32Hours: qualifyingCitation,
          operatedOnPublicRoadInCommerce: true,
          part382CoveredAndSafetySensitive: true,
          excludedActivityOnly: false,
        })
      ).toBe(expected);
    }
  );

  it("applies only to an identified surviving driver", () => {
    const otherPersonFatality = {
      driverNameSnapshot: "Driver One",
      driverCondition: "NoInjuries" as const,
      fatalities: 1,
      injuries: 0,
      towAway: false,
      driverReceivedMovingTrafficCitationWithin32Hours: false,
      operatedOnPublicRoadInCommerce: true,
      part382CoveredAndSafetySensitive: true,
      excludedActivityOnly: false,
    };
    expect(postAccidentTestRequiredByRule(otherPersonFatality)).toBe(true);
    expect(
      postAccidentTestRequiredByRule({
        ...otherPersonFatality,
        driverCondition: "Fatality",
      })
    ).toBe(false);
    expect(
      postAccidentTestRequiredByRule({
        ...otherPersonFatality,
        driverNameSnapshot: "",
      })
    ).toBe(false);
  });

  it("keeps unknown federal applicability distinct from false", () => {
    expect(
      postAccidentTestEligibility({
        operatedOnPublicRoadInCommerce: null,
        part382CoveredAndSafetySensitive: true,
        excludedActivityOnly: false,
      })
    ).toBe("Unknown");
    expect(
      postAccidentTestEligibility({
        operatedOnPublicRoadInCommerce: false,
        part382CoveredAndSafetySensitive: null,
        excludedActivityOnly: null,
      })
    ).toBe("NotEligible");
    expect(
      postAccidentTestEligibility({
        operatedOnPublicRoadInCommerce: true,
        part382CoveredAndSafetySensitive: true,
        excludedActivityOnly: false,
      })
    ).toBe("Eligible");
  });

  it("keeps DOT recordability tri-state until §390.5 scope is known", () => {
    const base = {
      fatalities: 0,
      injuries: 1,
      towAway: false,
      operatedOnPublicRoadInCommerce: null,
      excludedActivityOnly: null,
    };
    expect(dotRecordability(base)).toBe("NeedsReview");
    expect(
      dotRecordability({
        ...base,
        operatedOnPublicRoadInCommerce: true,
        excludedActivityOnly: false,
      })
    ).toBe("Recordable");
    expect(
      isDotRecordable({
        ...base,
        operatedOnPublicRoadInCommerce: true,
        excludedActivityOnly: false,
      })
    ).toBe(true);
    expect(
      dotRecordability({
        ...base,
        operatedOnPublicRoadInCommerce: false,
      })
    ).toBe("NotRecordable");
    expect(
      dotRecordability({
        ...base,
        excludedActivityOnly: true,
      })
    ).toBe("NotRecordable");
    expect(
      dotRecordability({
        ...base,
        injuries: 0,
        operatedOnPublicRoadInCommerce: null,
        excludedActivityOnly: null,
      })
    ).toBe("NotRecordable");
  });

  it("pins driver-condition minimums and contradictions", () => {
    expect(minimumCountsForCondition("NoInjuries")).toEqual({ fatalities: 0, injuries: 0 });
    expect(minimumCountsForCondition("Injured")).toEqual({ fatalities: 0, injuries: 0 });
    expect(minimumCountsForCondition("Hospitalized")).toEqual({ fatalities: 0, injuries: 1 });
    expect(minimumCountsForCondition("Fatality")).toEqual({ fatalities: 1, injuries: 0 });
    expect(conditionContradictsCounts("Injured", { fatalities: 0, injuries: 0 })).toBe(false);
    expect(conditionContradictsCounts("Hospitalized", { fatalities: 0, injuries: 0 })).toBe(true);
    expect(conditionContradictsCounts("Hospitalized", { fatalities: 0, injuries: 1 })).toBe(false);
    expect(conditionContradictsCounts("Fatality", { fatalities: 0, injuries: 4 })).toBe(true);
  });
});
