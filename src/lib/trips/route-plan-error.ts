export type TripRoutePlanErrorCode =
  | "mapbox_not_configured"
  | "mapbox_failed"
  | "mapbox_token_rejected"
  | "mapbox_invalid_response"
  | "mapbox_matrix_failed"
  | "mapbox_matrix_invalid_response"
  | "trip_route_stale"
  | "trip_route_not_planning"
  | "trip_route_too_large"
  | "trip_route_optimization_too_large"
  | "trip_route_optimization_impossible";

export class TripRoutePlanError extends Error {
  constructor(
    readonly code: TripRoutePlanErrorCode,
    message: string
  ) {
    super(message);
    this.name = "TripRoutePlanError";
  }
}
