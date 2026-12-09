import type { InspectionVM } from "@/lib/inspection-shared";
import type { ClaimLoadSummary } from "./claim-view";

/**
 * Client-safe wire shapes for the claims routes (types only — zero-import
 * at runtime). The hooks and screens import THESE, never claim-read.ts
 * (server-only, C-8). Dates are ISO strings; money is integer cents;
 * `approvedAmountCents: null` means NOT ADJUDICATED (C-5).
 */
export interface ClaimListRow {
  id: string;
  claimNumber: string;
  claimType: string;
  status: string;
  reportedDate: string;
  incidentDate: string | null;
  claimedAmountCents: number;
  approvedAmountCents: number | null;
  version: number;
  createdAt: string;
  load: { id: string; loadNumber: string | null } | null;
  vehicle: { id: string; rawVin: string | null; vehicleInfo: string | null } | null;
  customer: { id: string; name: string } | null;
  accident: { id: string; accidentNumber: string } | null;
}

export interface ClaimListPage {
  items: ClaimListRow[];
  nextCursor: string | null;
  loadSummary?: ClaimLoadSummary;
}

export interface ClaimDetail {
  id: string;
  claimNumber: string;
  claimType: string;
  status: string;
  incidentDate: string | null;
  reportedDate: string;
  description: string | null;
  orderId: string | null;
  loadId: string | null;
  vehicleId: string | null;
  inspectionId: string | null;
  driverId: string | null;
  truckId: string | null;
  trailerId: string | null;
  customerId: string | null;
  accidentId: string | null;
  claimedAmountCents: number;
  approvedAmountCents: number | null;
  reserveAmountCents: number | null;
  deductibleCents: number | null;
  insurerName: string | null;
  policyNumber: string | null;
  insurerClaimNumber: string | null;
  adjusterName: string | null;
  adjusterPhone: string | null;
  adjusterEmail: string | null;
  submittedAt: string | null;
  adjudicatedAt: string | null;
  closedAt: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  version: number;
  recordedByEmail: string | null;
  createdAt: string;
  updatedAt: string;
  order: { id: string; externalOrderId: string | null } | null;
  load: { id: string; loadNumber: string | null; origin: string; destination: string } | null;
  vehicle: { id: string; rawVin: string | null; vehicleInfo: string | null; vehicleType: string | null } | null;
  inspection: { id: string; status: string; pickupSignedAt: string | null; deliverySignedAt: string | null } | null;
  driver: { id: string; name: string } | null;
  truck: { id: string; unitNumber: string } | null;
  trailer: { id: string; unitNumber: string } | null;
  customer: { id: string; name: string } | null;
  accident: { id: string; accidentNumber: string } | null;
}

export interface ClaimLinkRow {
  id: string;
  damageId: string;
  vehicleId: string | null;
  /** C-30 snapshots — what the claim was FILED on. */
  phase: string;
  damageCodeSnapshot: string;
  estimateCents: number | null;
  repairVendor: string | null;
  /** Presence only; the key never leaves the server (audit #1). */
  hasRepairInvoice: boolean;
  createdAt: string;
  /** The LIVE mark beside the snapshot, so a drift ("now: MD") is visible. */
  damage: {
    id: string;
    code: string;
    phase: string;
    area: string | null;
    view: string | null;
    x: number | null;
    y: number | null;
  } | null;
}

export interface ClaimCostRow {
  id: string;
  category: string;
  direction: string;
  amountCents: number;
  description: string;
  vendor: string | null;
  incurredOn: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  recordedByEmail: string | null;
  createdAt: string;
}

export interface ClaimDetailResponse {
  claim: ClaimDetail;
  links: ClaimLinkRow[];
  costs: ClaimCostRow[];
  /** The BOL VM (ids and booleans only) or null when the claim cites no
   *  inspection / the inspection is not yet signed (readInspectionDocument's
   *  own C-2 guard). */
  evidence: InspectionVM | null;
  /** Σ adds − Σ subtracts over non-void ledger rows. */
  netCostCents: number;
}
