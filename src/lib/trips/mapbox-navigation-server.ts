import "server-only";

import { z } from "zod";
import type {
  RoutableTripRoutePoint,
  RoutedTripLegInput,
} from "./route-plan";
import { TripRoutePlanError } from "./route-plan-error";

export const MAPBOX_STYLE_URL = "mapbox://styles/mapbox/streets-v12" as const;
export const MAPBOX_PROFILE = "mapbox/driving" as const;
export const MAX_MAPBOX_COORDINATES = 25;
export const MAX_MAPBOX_ROUTE_POINTS = 250;
export const MAPBOX_DIRECTIONS_CONCURRENCY = 2;
const MAPBOX_TIMEOUT_MS = 15_000;
export const MAPBOX_ROUTE_TIMEOUT_MS = 30_000;

/**
 * Return only a browser-safe Mapbox token. Secret-token configuration must
 * never cross a server response boundary.
 */
export function publicMapboxToken(): string | null {
  const explicit = process.env.MAPBOX_PUBLIC_TOKEN?.trim();
  if (explicit?.startsWith("pk.")) return explicit;
  const shared = process.env.MAPBOX_TOKEN?.trim();
  return shared?.startsWith("pk.") ? shared : null;
}

const coordinateSchema = z.tuple([
  z.number().min(-180).max(180),
  z.number().min(-90).max(90),
]);
const lineStringSchema = z.object({
  type: z.literal("LineString"),
  coordinates: z.array(coordinateSchema).min(2),
});
const mapboxStepSchema = z.object({
  distance: z.number().finite().nonnegative(),
  duration: z.number().finite().nonnegative(),
  geometry: lineStringSchema,
}).passthrough();
const mapboxLegSchema = z.object({
  distance: z.number().finite().nonnegative(),
  duration: z.number().finite().nonnegative(),
  steps: z.array(mapboxStepSchema).min(1),
}).passthrough();
const mapboxResponseSchema = z.object({
  code: z.string(),
  routes: z.array(z.object({
    distance: z.number().finite().nonnegative(),
    duration: z.number().finite().nonnegative(),
    legs: z.array(mapboxLegSchema),
  }).passthrough()).optional(),
}).passthrough();
const matrixCellSchema = z.number().finite().nonnegative().nullable();
const mapboxMatrixSchema = z.object({
  code: z.string(),
  durations: z.array(z.array(matrixCellSchema)).optional(),
}).passthrough();

function navigationToken(): string {
  const token = process.env.MAPBOX_TOKEN?.trim() || process.env.MAPBOX_PUBLIC_TOKEN?.trim();
  if (!token) {
    throw new TripRoutePlanError(
      "mapbox_not_configured",
      "Mapbox routing is not configured for this environment."
    );
  }
  return token;
}

/** Server-only capability check; no token value crosses this boundary. */
export function isMapboxNavigationConfigured(): boolean {
  return Boolean(
    process.env.MAPBOX_TOKEN?.trim() || process.env.MAPBOX_PUBLIC_TOKEN?.trim()
  );
}

function coordinateList(points: readonly RoutableTripRoutePoint[]): string {
  return points
    .map(({ longitude, latitude }) => `${longitude},${latitude}`)
    .join(";");
}

function chunksOf(
  points: readonly RoutableTripRoutePoint[]
): RoutableTripRoutePoint[][] {
  const chunks: RoutableTripRoutePoint[][] = [];
  for (
    let start = 0;
    start < points.length - 1;
    start += MAX_MAPBOX_COORDINATES - 1
  ) {
    chunks.push(points.slice(start, start + MAX_MAPBOX_COORDINATES));
  }
  return chunks;
}

/** Number of paid Directions requests needed for one ordered route. */
export function mapboxDirectionsRequestCount(pointCount: number): number {
  if (!Number.isSafeInteger(pointCount) || pointCount < 0) {
    throw new RangeError("Mapbox route point count must be a non-negative safe integer.");
  }
  if (pointCount > MAX_MAPBOX_ROUTE_POINTS) {
    throw new TripRoutePlanError(
      "trip_route_too_large",
      `Trip routes currently support up to ${MAX_MAPBOX_ROUTE_POINTS} points.`
    );
  }
  return pointCount < 2
    ? 0
    : Math.ceil((pointCount - 1) / (MAX_MAPBOX_COORDINATES - 1));
}

function joinedStepGeometry(
  steps: z.infer<typeof mapboxStepSchema>[]
): Array<[number, number]> {
  const coordinates: Array<[number, number]> = [];
  for (const step of steps) {
    for (const coordinate of step.geometry.coordinates) {
      const point: [number, number] = [coordinate[0], coordinate[1]];
      const last = coordinates.at(-1);
      if (!last || last[0] !== point[0] || last[1] !== point[1]) {
        coordinates.push(point);
      }
    }
  }
  if (coordinates.length < 2) {
    throw new TripRoutePlanError(
      "mapbox_invalid_response",
      "Mapbox returned incomplete road geometry for this route."
    );
  }
  return coordinates;
}

async function routeChunk(
  points: RoutableTripRoutePoint[],
  token: string,
  fetcher: typeof fetch,
  routeSignal: AbortSignal
): Promise<RoutedTripLegInput[]> {
  const url = new URL(
    `https://api.mapbox.com/directions/v5/${MAPBOX_PROFILE}/${coordinateList(points)}`
  );
  url.searchParams.set("alternatives", "false");
  url.searchParams.set("steps", "true");
  url.searchParams.set("overview", "false");
  url.searchParams.set("geometries", "geojson");
  url.searchParams.set("access_token", token);

  let response: Response;
  try {
    response = await fetcher(url, {
      cache: "no-store",
      signal: AbortSignal.any([
        routeSignal,
        AbortSignal.timeout(MAPBOX_TIMEOUT_MS),
      ]),
    });
  } catch {
    throw new TripRoutePlanError(
      "mapbox_failed",
      "Mapbox could not calculate this route. Try again in a moment."
    );
  }
  if (!response.ok) {
    throw new TripRoutePlanError(
      response.status === 401 || response.status === 403
        ? "mapbox_token_rejected"
        : response.status >= 400 && response.status < 500
          ? "mapbox_invalid_response"
          : "mapbox_failed",
      response.status === 401 || response.status === 403
        ? "Mapbox rejected the configured routing token."
        : response.status >= 400 && response.status < 500
          ? "Mapbox could not route the supplied Trip points."
          : "Mapbox could not calculate this route. Try again in a moment."
    );
  }
  const parsed = mapboxResponseSchema.safeParse(
    await response.json().catch(() => null)
  );
  const route = parsed.success && parsed.data.code === "Ok"
    ? parsed.data.routes?.[0]
    : null;
  if (!route || route.legs.length !== points.length - 1) {
    throw new TripRoutePlanError(
      "mapbox_invalid_response",
      "Mapbox returned an incomplete route for these stops."
    );
  }
  return route.legs.map((leg, index) => ({
    from: points[index],
    to: points[index + 1],
    distanceMeters: Math.round(leg.distance),
    durationSeconds: Math.round(leg.duration),
    geometry: joinedStepGeometry(leg.steps),
  }));
}

export async function mapboxDirections(
  points: readonly RoutableTripRoutePoint[],
  fetcher: typeof fetch = fetch,
  requestSignal?: AbortSignal
): Promise<RoutedTripLegInput[]> {
  mapboxDirectionsRequestCount(points.length);
  if (points.length < 2) {
    throw new TripRoutePlanError(
      "mapbox_invalid_response",
      "Mapbox routing requires at least two Trip points."
    );
  }
  const token = navigationToken();
  const routeChunks = chunksOf(points);
  const routedChunks = new Array<RoutedTripLegInput[]>(routeChunks.length);
  const controller = new AbortController();
  const routeSignal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(MAPBOX_ROUTE_TIMEOUT_MS),
    ...(requestSignal ? [requestSignal] : []),
  ]);
  if (routeSignal.aborted) {
    throw new TripRoutePlanError(
      "mapbox_failed",
      "Mapbox routing was cancelled before it could start."
    );
  }
  let stopped = false;
  let nextChunk = 0;
  async function routeWorker(): Promise<void> {
    while (!stopped && !routeSignal.aborted && nextChunk < routeChunks.length) {
      const index = nextChunk;
      nextChunk += 1;
      try {
        routedChunks[index] = await routeChunk(
          routeChunks[index],
          token,
          fetcher,
          routeSignal
        );
      } catch (error) {
        stopped = true;
        controller.abort();
        throw error;
      }
    }
  }
  await Promise.all(
    Array.from(
      { length: Math.min(MAPBOX_DIRECTIONS_CONCURRENCY, routeChunks.length) },
      () => routeWorker()
    )
  );
  if (
    routeSignal.aborted ||
    !routeChunks.every((_chunk, index) => routedChunks[index] != null)
  ) {
    throw new TripRoutePlanError(
      "mapbox_failed",
      "Mapbox routing did not complete every Trip leg."
    );
  }
  return routedChunks.flat();
}

export async function mapboxDurationMatrix(
  points: readonly RoutableTripRoutePoint[],
  fetcher: typeof fetch = fetch,
  requestSignal?: AbortSignal
): Promise<Array<Array<number | null>>> {
  if (points.length < 2 || points.length > MAX_MAPBOX_COORDINATES) {
    throw new TripRoutePlanError(
      "trip_route_optimization_too_large",
      `Route suggestions support 2 to ${MAX_MAPBOX_COORDINATES} route points.`
    );
  }
  if (requestSignal?.aborted) {
    throw new TripRoutePlanError(
      "mapbox_matrix_failed",
      "Mapbox route comparison was cancelled before it could start."
    );
  }
  const url = new URL(
    `https://api.mapbox.com/directions-matrix/v1/${MAPBOX_PROFILE}/${coordinateList(points)}`
  );
  url.searchParams.set("annotations", "duration");
  url.searchParams.set("access_token", navigationToken());
  let response: Response;
  try {
    response = await fetcher(url, {
      cache: "no-store",
      signal: AbortSignal.any([
        AbortSignal.timeout(MAPBOX_TIMEOUT_MS),
        ...(requestSignal ? [requestSignal] : []),
      ]),
    });
  } catch {
    throw new TripRoutePlanError(
      "mapbox_matrix_failed",
      "Mapbox could not compare the possible stop orders. Try again in a moment."
    );
  }
  if (!response.ok) {
    throw new TripRoutePlanError(
      response.status === 401 || response.status === 403
        ? "mapbox_token_rejected"
        : response.status >= 400 && response.status < 500
          ? "mapbox_matrix_invalid_response"
          : "mapbox_matrix_failed",
      response.status === 401 || response.status === 403
        ? "Mapbox rejected the configured routing token."
        : response.status >= 400 && response.status < 500
          ? "Mapbox could not compare the supplied Trip points."
          : "Mapbox could not compare every possible Trip leg."
    );
  }
  const parsed = mapboxMatrixSchema.safeParse(
    await response.json().catch(() => null)
  );
  const durations = parsed.success && parsed.data.code === "Ok"
    ? parsed.data.durations
    : null;
  if (
    !durations ||
    durations.length !== points.length ||
    durations.some((row) => row.length !== points.length)
  ) {
    throw new TripRoutePlanError(
      "mapbox_matrix_invalid_response",
      "Mapbox returned an incomplete Trip comparison."
    );
  }
  return durations.map((row) =>
    row.map((value) => value == null ? null : Math.round(value))
  );
}
