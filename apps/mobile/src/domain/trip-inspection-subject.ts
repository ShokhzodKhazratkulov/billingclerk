import type { MobileTripWorkTrip } from '@billingclerk/shared/mobile/trip-work-contract';
import type { InspectionTripScope } from '@/inspection/store-types';
import type { MobileLoad } from './types';

export interface InspectionRouteIdentity {
  loadId: string;
  phase: 'Pickup' | 'Delivery';
  vehicleId: string | null;
  tripScope: InspectionTripScope | null;
}

export interface InspectionSubject {
  identity: InspectionRouteIdentity;
  loadNumber: string | null;
  origin: string;
  destination: string;
  vehicleInfo: string | null;
  vehicleType: string | null;
  vin: string | null;
  vinLast6: string | null;
  manifestVehicleIds: string[];
  cod: {
    required: boolean;
    amountDueCents: number | null;
    hasCollection: boolean;
  };
}

export function directInspectionSubject(
  load: MobileLoad,
  phase: 'Pickup' | 'Delivery',
  vehicleId: string | null
): InspectionSubject {
  const vehicle = load.vehicles.find((candidate) => candidate.id === vehicleId) ?? null;
  return {
    identity: { loadId: load.id, phase, vehicleId, tripScope: null },
    loadNumber: load.loadNumber,
    origin: load.origin,
    destination: load.destination,
    vehicleInfo: vehicle?.vehicleInfo ?? load.vehicleInfo,
    vehicleType: load.vehicleType,
    vin: vehicle?.rawVin ?? load.vin,
    vinLast6: vehicle?.vinLast6 ?? load.vinLast6,
    manifestVehicleIds: load.vehicles.map((candidate) => candidate.id),
    cod: {
      required: load.isCod,
      amountDueCents: null,
      hasCollection: false,
    },
  };
}

export function tripInspectionSubject(
  trip: MobileTripWorkTrip,
  input: {
    loadId: string;
    phase: 'Pickup' | 'Delivery';
    vehicleId: string | null;
    tripScope: InspectionTripScope;
  }
): InspectionSubject | null {
  const movement = trip.movements.find(
    (candidate) => candidate.id === input.tripScope.movementId
  );
  if (
    !movement ||
    movement.loadId !== input.loadId ||
    movement.vehicleId !== input.vehicleId ||
    (input.phase === 'Pickup'
      ? movement.pickupStopId
      : movement.deliveryStopId) !== input.tripScope.stopId
  ) {
    return null;
  }
  const load = trip.loads.find((candidate) => candidate.id === input.loadId);
  if (!load) return null;
  return {
    identity: {
      loadId: input.loadId,
      phase: input.phase,
      vehicleId: input.vehicleId,
      tripScope: input.tripScope,
    },
    loadNumber: load.loadNumber,
    origin: load.origin,
    destination: load.destination,
    vehicleInfo: movement.vehicle.vehicleInfo,
    vehicleType: movement.vehicle.vehicleType,
    vin: movement.vehicle.rawVin,
    vinLast6: movement.vehicle.vinLast6,
    manifestVehicleIds: trip.movements
      .filter((candidate) => candidate.loadId === input.loadId)
      .map((candidate) => candidate.vehicleId),
    cod: {
      required: load.cod.required,
      amountDueCents: load.cod.amountDueCents,
      hasCollection: load.cod.collection !== null,
    },
  };
}
