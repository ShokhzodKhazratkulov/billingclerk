import type { TripOpportunityPoolSummary } from "./opportunity-contract";

export interface TripOpportunityEmptyState {
  heading: string;
  detail: string;
}

/** Keep the organization-wide freight count distinct from exact Trip admission. */
export function tripOpportunityEmptyState(
  pool: TripOpportunityPoolSummary
): TripOpportunityEmptyState {
  if (pool.consideredCount === 0) {
    return {
      heading: "No route-ready load in this Trip window",
      detail:
        "The board's Ready count is organization-wide. This Trip check additionally requires pickup and delivery inside its planned window, verified endpoint coordinates, and an exact vehicle manifest. Nothing was auto-added.",
    };
  }
  return {
    heading: "No load currently clears every constraint",
    detail: `${pool.excludedCount} load${pool.excludedCount === 1 ? " was" : "s were"} excluded by appointments, custody, capacity, coordinates, or settlement truth. Nothing was auto-added.`,
  };
}
