import type { InspectionTripScope } from '@/inspection/store-types';

export type InspectionScopeParams = {
  tripId?: string;
  stopId?: string;
  movementId?: string;
};

export type ParsedInspectionScope =
  | { kind: 'direct'; tripScope: null }
  | { kind: 'trip'; tripScope: InspectionTripScope }
  | { kind: 'invalid'; tripScope: null };

/** All three Trip identifiers travel together or the route fails closed. */
export function parseInspectionScope(
  params: InspectionScopeParams
): ParsedInspectionScope {
  const values = [params.tripId, params.stopId, params.movementId];
  if (values.every((value) => value === undefined)) {
    return { kind: 'direct', tripScope: null };
  }
  if (values.every((value) => typeof value === 'string' && value.length > 0)) {
    return {
      kind: 'trip',
      tripScope: {
        tripId: params.tripId as string,
        stopId: params.stopId as string,
        movementId: params.movementId as string,
      },
    };
  }
  return { kind: 'invalid', tripScope: null };
}
