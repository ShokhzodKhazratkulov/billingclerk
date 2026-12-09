import type {
  DriverCondition,
  PostAccidentTestEligibility,
} from "./vocabulary";

/** Conservative §382.303 reading: injuries means treatment away from scene. */
export const POST_ACCIDENT_TEST_RULE = {
  fatality: true,
  citationWithInjury: true,
  citationWithTowAway: true,
  injuryThreshold: 1,
} as const;

export interface PostAccidentTestFacts {
  /** Immutable name retained on the register; the internal Driver FK is not
   * the statutory identity and may legitimately be null. */
  driverNameSnapshot: string | null;
  driverCondition: DriverCondition;
  fatalities: number;
  injuries: number;
  towAway: boolean;
  /** Citation issued to the involved CMV driver, never another motorist. */
  driverReceivedMovingTrafficCitationWithin32Hours: boolean;
  operatedOnPublicRoadInCommerce: boolean | null;
  part382CoveredAndSafetySensitive: boolean | null;
  excludedActivityOnly: boolean | null;
}

export function postAccidentTestEligibility(
  facts: Pick<
    PostAccidentTestFacts,
    | "operatedOnPublicRoadInCommerce"
    | "part382CoveredAndSafetySensitive"
    | "excludedActivityOnly"
  >
): PostAccidentTestEligibility {
  if (
    facts.operatedOnPublicRoadInCommerce === false ||
    facts.part382CoveredAndSafetySensitive === false ||
    facts.excludedActivityOnly === true
  ) {
    return "NotEligible";
  }
  if (
    facts.operatedOnPublicRoadInCommerce === true &&
    facts.part382CoveredAndSafetySensitive === true &&
    facts.excludedActivityOnly === false
  ) {
    return "Eligible";
  }
  return "Unknown";
}

export function postAccidentTestRequiredByRule(
  facts: PostAccidentTestFacts
): boolean {
  // §382.303(a)/(b) applies to the surviving driver who operated the CMV.
  // A fatality count may describe another person, so driverCondition—not the
  // count—determines whether the identified driver survived.
  if (
    !facts.driverNameSnapshot?.trim() ||
    facts.driverCondition === "Fatality"
  ) {
    return false;
  }
  if (postAccidentTestEligibility(facts) !== "Eligible") return false;
  if (POST_ACCIDENT_TEST_RULE.fatality && facts.fatalities > 0) return true;
  if (!facts.driverReceivedMovingTrafficCitationWithin32Hours) return false;
  if (
    POST_ACCIDENT_TEST_RULE.citationWithInjury &&
    facts.injuries >= POST_ACCIDENT_TEST_RULE.injuryThreshold
  ) {
    return true;
  }
  return POST_ACCIDENT_TEST_RULE.citationWithTowAway && facts.towAway;
}

export type DotRecordability =
  | "Recordable"
  | "NotRecordable"
  | "NeedsReview";

export interface DotRecordabilityFacts {
  fatalities: number;
  injuries: number;
  towAway: boolean;
  operatedOnPublicRoadInCommerce: boolean | null;
  excludedActivityOnly: boolean | null;
}

/** §390.5 accident scope plus its severity threshold. Unknown scope is never
 * promoted to a definitive regulatory classification. */
export function dotRecordability(
  facts: DotRecordabilityFacts
): DotRecordability {
  const hasRecordableSeverity =
    facts.fatalities > 0 || facts.injuries > 0 || facts.towAway;
  if (!hasRecordableSeverity) return "NotRecordable";
  if (
    facts.operatedOnPublicRoadInCommerce === false ||
    facts.excludedActivityOnly === true
  ) {
    return "NotRecordable";
  }
  if (
    facts.operatedOnPublicRoadInCommerce === true &&
    facts.excludedActivityOnly === false
  ) {
    return "Recordable";
  }
  return "NeedsReview";
}

export function isDotRecordable(facts: DotRecordabilityFacts): boolean {
  return dotRecordability(facts) === "Recordable";
}

/** Identity/location facts are retained while scope remains unresolved so a
 * later compliance decision cannot leave a recordable entry incomplete. */
export function needsDotRegisterIdentity(
  facts: DotRecordabilityFacts
): boolean {
  return dotRecordability(facts) !== "NotRecordable";
}

export function minimumCountsForCondition(
  condition: DriverCondition
): { fatalities: number; injuries: number } {
  if (condition === "Fatality") return { fatalities: 1, injuries: 0 };
  // `injuries` means treatment away from the scene. The separate `Injured`
  // condition means treated at scene / not hospitalized, so it must not
  // fabricate an away-scene injury or a DOT / §382.303 trigger.
  if (condition === "Hospitalized") {
    return { fatalities: 0, injuries: 1 };
  }
  return { fatalities: 0, injuries: 0 };
}

export function conditionContradictsCounts(
  condition: DriverCondition,
  facts: { fatalities: number; injuries: number }
): boolean {
  const minimum = minimumCountsForCondition(condition);
  return (
    facts.fatalities < minimum.fatalities || facts.injuries < minimum.injuries
  );
}
