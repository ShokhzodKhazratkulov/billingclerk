import type { InspectionStatus } from "@/lib/inspection-shared";

/** Client-safe DTO for the fleet-wide inspection index. */
export interface InspectionIndexRow {
  id: string;
  status: InspectionStatus;
  load: {
    id: string;
    loadNumber: string | null;
    origin: string;
    destination: string;
  };
  driver: { id: string; name: string } | null;
  damageCount: number;
  photoCounts: { Pickup: number; Delivery: number; total: number };
  createdAt: string;
  pickupSignedAt: string | null;
  deliverySignedAt: string | null;
}

export interface InspectionIndexPage {
  rows: InspectionIndexRow[];
  nextCursor: string | null;
}
