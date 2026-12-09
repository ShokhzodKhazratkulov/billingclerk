/**
 * Client-safe road geometry for one exact driver Trip generation.
 *
 * The office route plan also contains customer economics and a browser Mapbox
 * token. Neither belongs on a driver's phone. This contract deliberately
 * carries only version-bound LineStrings and the minimum typed incomplete
 * state needed to fall back to the ordered stop rail.
 */

export const MAX_MOBILE_TRIP_ROUTE_LINES = 249;
export const MAX_MOBILE_TRIP_ROUTE_COORDINATES = 50_000;

export type MobileTripRouteCoordinate = [longitude: number, latitude: number];

export interface MobileTripRouteLine {
  id: string;
  fromPointId: string;
  toPointId: string;
  coordinates: MobileTripRouteCoordinate[];
}

export interface MobileTripRouteReady {
  status: "ready";
  tripId: string;
  tripVersion: number;
  provider: "mapbox";
  generatedAt: string;
  lines: MobileTripRouteLine[];
}

export interface MobileTripRouteIncomplete {
  status: "incomplete";
  tripId: string;
  tripVersion: number;
  reason: "coordinates_missing" | "not_enough_points";
  missingPointIds: string[];
}

export type MobileTripRouteGeometry =
  | MobileTripRouteReady
  | MobileTripRouteIncomplete;
