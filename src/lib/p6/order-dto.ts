/** Client/server-safe P6 read DTOs. */
export interface OrderVehicle {
  id: string;
  orderId: string;
  assignedLoadId: string | null;
  position: number;
  vehicleInfo: string | null;
  rawVin: string | null;
  normalizedVin: string | null;
  vehicleType: string | null;
  vehicleColor: string | null;
  vehicleWeight: string | null;
  vehicleDimensions: string | null;
  vehicleLotNumber: string | null;
  source: string;
  needsReview: boolean;
  updatedAt: string;
}

export interface LoadOrder {
  id: string;
  externalOrderId: string | null;
  updatedAt: string;
  allocationStatus?: "Draft" | "Confirmed" | string;
  /** Used by Dispatch to explain the server's shared-order reassignment lock. */
  _count?: { loads: number };
  vehicles: OrderVehicle[];
  financials: {
    grossRate: number;
    invoiceStatus: string;
    paidAmountCents: number | null;
  } | null;
}
