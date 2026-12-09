import type { ParsedDocument } from "@/lib/validation";
import type { Driver, Load } from "@/lib/hooks/use-loads";
import { toDollars } from "@/lib/money";
import { isActiveDriver } from "@/lib/driver-status";
import { isTripExecutedLoad } from "@/lib/trips/execution-scope";

export interface NewLoadPrefill {
  aiData: ParsedDocument;
  driverId?: string;
  /** Server-signed Mapbox facts carried only by Trip candidate promotion. */
  tripLocationReceipts?: { pickup: string; delivery: string };
}

export function availableDuplicateDriverId(
  driverId: string | undefined,
  drivers: Pick<Driver, "id" | "status">[]
): string | undefined {
  return driverId && drivers.some((driver) => driver.id === driverId && isActiveDriver(driver))
    ? driverId
    : undefined;
}

/** Shallow-copy only: operational fields carry over; identity, dates and evidence do not. */
export function duplicateLoadPrefill(load: Load): NewLoadPrefill {
  const tripExecuted = isTripExecutedLoad(load);
  const assignedVehicles = load.order?.vehicles
    .filter((vehicle) => vehicle.assignedLoadId === load.id)
    .sort((a, b) => a.position - b.position);
  const vehicles = assignedVehicles?.length
    ? assignedVehicles.map((vehicle) => ({
        vehicleInfo: vehicle.vehicleInfo,
        rawVin: vehicle.rawVin,
        vehicleType: vehicle.vehicleType,
        vehicleColor: vehicle.vehicleColor,
        vehicleWeight: vehicle.vehicleWeight,
        vehicleDimensions: vehicle.vehicleDimensions,
        vehicleLotNumber: vehicle.vehicleLotNumber,
      }))
    : undefined;
  return {
    // A Trip owns driver/equipment/pay. A duplicated record is a new direct
    // Load, so inheriting those Trip-controlled facts would mint stale money
    // and an unreviewed assignment outside the Trip workflow.
    driverId: tripExecuted ? undefined : (load.driverId ?? undefined),
    aiData: {
      customerName: load.customerName,
      loadNumber: null,
      vehicleInfo: load.vehicleInfo,
      vin: load.vin,
      schemaVersion: vehicles ? 2 : undefined,
      declaredVehicleCount: vehicles?.length,
      vehicles,
      vehicleCount: vehicles?.length ?? load.vehicleCount ?? 1,
      origin: load.origin,
      originAddress: load.originAddress,
      destination: load.destination,
      destinationAddress: load.destinationAddress,
      pickupDate: null,
      deliveryDate: null,
      promisedDeliveryDate: null,
      distanceMiles: load.distanceMiles,
      grossRate: load.financials ? toDollars(load.financials.grossRate) : null,
      driverPay: tripExecuted
        ? null
        : load.financials
          ? toDollars(load.financials.driverPay)
          : null,
      paymentTerms: load.paymentTerms,
      carrierMC: load.carrierMC,
      specialInstructions: load.specialInstructions ?? null,
    },
  };
}
