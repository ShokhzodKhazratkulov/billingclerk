/**
 * Load/Driver/Customer read + write shapes shared by the TanStack Query hooks
 * in use-loads.ts.
 *
 * Split out of use-loads.ts (LOC ratchet, docs/ENGINEERING_STANDARDS.md
 * "Limits") — TYPES ONLY, no runtime code. Re-exported in full (`export
 * type { ... }`) from use-loads.ts so every existing
 * `import type { X } from "@/lib/hooks/use-loads"` keeps working unchanged.
 *
 * No "use client" directive needed: this module has zero runtime exports and
 * zero server imports (C-8-safe by construction — it imports nothing).
 *
 * Money note (AGENTS.md): all money is integer CENTS on the wire. These types
 * describe the shapes only — do NOT coerce/format money in this layer.
 */

import type { LoadOrder } from "@/lib/p6/order-dto";
import type { InvoiceDocumentEligibility } from "@/lib/invoice-gate";

// ---------------------------------------------------------------------------
// Shapes — typed from the dashboard render map + the API/Zod schemas.
// These are READ shapes (what the API returns). They are intentionally loose on
// the long tail of optional text columns but precise on the fields the UI reads.
// ---------------------------------------------------------------------------

export type LoadStatus = "Pending" | "InTransit" | "Delivered" | "Cancelled";
// Mirrors the canonical INVOICE_STATUSES (invoice-status.ts). "Invoiced" was
// missing here — a drift the Phase C status-vocab audit fixed (a freshly-invoiced
// row's status is "Invoiced", which this union has to admit).
export type InvoiceStatus = "Pending" | "Invoiced" | "Sent" | "Overdue" | "Paid";

/** Nested financials. All money fields are integer CENTS. `netProfit` is
 *  derived server-side and is never written from the client. */
export interface LoadFinancials {
  /** Financials.id — the FK the AR-agent keys AgentAction.entityId on
   *  (entityType:"Financials"). Lets the billing table map a Proposed
   *  AgentAction back to its row without a per-row fetch. */
  id: string;
  grossRate: number; // cents
  /** Approved/billable invoice-only charges; excluded from driver settlement. */
  invoiceAccessorialCents?: number; // cents; absent only on a rolling/legacy payload
  driverPay: number; // cents
  netProfit: number; // cents — server-derived, read-only on the client
  invoiceStatus: InvoiceStatus | string;
  dueDate: string | null; // ISO string or null
  /** Allocated invoice number (INV-YYYYMM-NNNN) once the load is invoiced; null
   *  until then. Set by createInvoice (web POST /api/invoices or the bot). */
  invoiceNumber: string | null;
  /** When the invoice was marked paid (ISO) or null. */
  paidDate: string | null;
  /** The PAYER's remittance reference from their payment document (Manheim pay#,
   *  Syngin VENDPYMT#, TriumphPay Ref#, CarsArrive/Acertus/ACV voucher). Null until
   *  a payment is reconciled against an external remittance. Distinct from invoiceNumber. */
  paymentReference?: string | null;
  /** When the invoice was first created/Invoiced (ISO) or null (P-DASH.0). Backs
   *  Billing-Lag + an invoice-anchored DSO; stamped once at the atomic claim. */
  invoiceVoidedAt?: string | null;
  invoicedAt?: string | null;
  /** When the invoice was first marked Sent (ISO) or null (P-DASH.0). */
  sentAt?: string | null;
  /** AR-agent substrate: integer CENTS actually received. null = UNKNOWN (legacy
   *  rows + QBO-synced payments), NEVER 0. Set when a human marks the invoice Paid
   *  through the capture step (default = full gross). */
  paidAmountCents?: number | null;
  /** Approved non-cash balance reductions derived from active short-pay and
   *  adjustment ledger rows. null = no ledger measurement yet, never 0. */
  writeOffCents?: number | null;
  /** ACC-5 invoice remit-to assignment. Null = carrier; assignment alone does
   * not establish a factor advance. */
  assignedFactorId?: string | null;
}

/** The linked broker contact, joined via customerId — present when the API
 *  includes the relation (GET /api/loads). Powers the load-drawer contact card:
 *  who to call to chase this load. Null on a load with no customer match. */
export interface LoadCustomer {
  id: string;
  name: string;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  mcNumber: string | null;
  address: string | null;
  status: string;
  requiredInvoiceDocs?: string[];
}

export interface Load {
  id: string;
  orderId?: string | null;
  splitSequence?: number;
  order?: LoadOrder | null;
  customerName: string;
  /** FK to the broker Customer (set server-side via resolveCustomerId). */
  customerId: string | null;
  /** Linked broker for the drawer contact card; present on GET /api/loads. */
  customer: LoadCustomer | null;
  /** ACC-2 compact server projection used by the shared client/server gate. */
  invoiceDocs?: InvoiceDocumentEligibility;
  loadNumber: string | null;
  status: LoadStatus | string;
  vehicleInfo: string | null;
  origin: string | null;
  destination: string | null;
  originAddress: string | null;
  destinationAddress: string | null;
  /** Server-geocoded lane endpoints (MapLibre prerequisite). Additive,
   *  nullable — null means unresolved/not-yet-geocoded, never "at 0,0"
   *  (see lib/geocode-load.ts). Present on GET /api/loads. */
  originLat?: number | null;
  originLng?: number | null;
  destLat?: number | null;
  destLng?: number | null;
  pickupDate: string | null;
  boardPosition: number | null;
  delayReason: string | null;
  delayedAt: string | null;
  /** Actual delivered-on date; the revenue/DSO/cycle-time anchor. */
  deliveryDate: string | null;
  /** Committed deliver-by date used for On-Time %. */
  promisedDeliveryDate: string | null;
  /** Loaded miles for this lane; backs $/mile when present. */
  distanceMiles: number | null;
  /**
   * Where distanceMiles came from: "stated" (rate-con), "manual" (typed), or
   * "calculated" (lane lookup). Null on legacy rows. Drives the "(est.)" label
   * so an estimate is never read as a contract number.
   */
  milesSource?: "stated" | "manual" | "calculated" | null;
  /** Cars on this load (DB default 1). Backs $/car + cars/load economics. */
  vehicleCount: number | null;
  dispatchDate: string | null;
  createdAt: string;
  paymentTerms: string | null;
  /** FK to a Driver — the canonical assignment used by dispatch + the dossier. */
  driverId: string | null;
  /** The assigned driver, joined via driverId — the source of truth for display.
   *  Present when the API includes the relation (GET /api/loads). */
  driver: {
    id: string;
    name: string;
    truckId?: string | null;
    trailerId?: string | null;
    truck?: { id: string; unitNumber: string } | null;
    trailer?: { id: string; unitNumber: string } | null;
  } | null;
  /** Minimal mobile-workflow state used to explain reassignment locks in Dispatch. */
  driverWorkflow?: { state: string } | null;
  /** Legacy denormalized display string; prefer `driver?.name`. */
  driverAssigned: string | null;
  /** Effective read-only equipment: active Trip first, otherwise Driver profile. */
  truckId: string | null;
  trailerId: string | null;
  truck: { id: string; unitNumber: string } | null;
  trailer: { id: string; unitNumber: string } | null;
  /** Explains which server-owned equipment relation produced the effective rig. */
  equipmentSource?: "trip" | "driver";
  /** Active execution owner. Pay/contribution for this Load lives at Trip grain. */
  tripId?: string | null;
  tripNumber?: string | null;
  additionalNotes: string | null;
  /** Transport instructions captured during booking/import. */
  specialInstructions?: string | null;
  vin: string | null;
  vehicleType: string | null;
  carrierName: string | null;
  carrierMC: string | null;
  sourceDocumentKey: string | null;
  contentHash: string | null;
  needsReview: boolean;
  /** OWNER RULE (locked): "BILL" (normal invoice/AR lifecycle) or "COD" (driver
   *  collects cash at delivery; excluded from AR aging/dunning server-side). DB
   *  default "BILL", so a live row always carries a value. */
  paymentMethod: "BILL" | "COP" | "COD";
  collectionAmountCents?: number | null;
  collectionPayer?: string | null;
  collectionInstrument?: string | null;
  /** Finalized statement stamp plus defensive Draft-line signal. Dispatch uses
   * these to explain the server's settled-payroll reassignment lock up front. */
  settledOnSettlementId?: string | null;
  hasSettlementLine?: boolean;
  financials: LoadFinancials | null;
  compensation?: {
    allocatedGrossCents: number;
    driverPayCents: number;
    netProfitCents: number;
    allocationStatus: string;
  } | null;
}

export interface Driver {
  id: string;
  name: string;
  /** e.g. "Company Driver" / "Owner Operator" — shown next to the name. */
  type: string | null;
  /** Company-cut percentage 0–100 (NOT money). Drives the settlement preview. */
  marginPercent: number;
  phone: string | null;
  email: string | null;
  licenseNumber: string | null;
  /** @deprecated derived mirror of truck.unitNumber; read `driver.truck?.unitNumber`
   *  instead. The column stays on the wire because an installed mobile build
   *  parses it as a REQUIRED key (apps/mobile/src/lib/schemas.ts:201) — a web
   *  deploy cannot patch that. Pinned; drops in the PR that ships the mobile
   *  release removing it (prisma/schema.prisma's truckNumber comment). */
  truckNumber: string | null;
  truckId: string | null;
  trailerId: string | null;
  truck: { id: string; unitNumber: string; status: string; archivedAt: string | null } | null;
  trailer: {
    id: string;
    unitNumber: string;
    status: string;
    archivedAt: string | null;
    trailerType: string;
    nominalVehicleCapacity: number;
    enclosed: boolean;
  } | null;
  /** "Active" (assignable) or "Inactive" (retired). DB default "Active", so a
   *  live row always has it; null only on the loosest read paths (legacy). */
  status: "Active" | "Inactive" | null;
  /** P-DASH.0: target cars/week for Fleet Utilization %. null = unset (the
   *  utilization metric falls back to its trailing-peak proxy). */
  weeklyCarCapacity: number | null;
  /** Null inherits the org COD settlement policy. */
  codSettlementPolicy: "off" | "full" | "companyShare" | null;
  /** Wave D: new fuel purchases naming this driver default to settlement chargeback. */
  fuelChargebackDefault: boolean;
}

/** A Customer/broker master record (subset the UI reads — the GET returns the full
 *  row; we only type what callers touch: name for the +New-Load autocomplete and
 *  the broker filter, terms/status for autofill + the blocklist guard later). */
export interface Customer {
  id: string;
  name: string;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  mcNumber: string | null;
  address: string | null;
  paymentTerms: string | null;
  /** Integer cents; null means no limit, while 0 means no new exposure. */
  creditLimitCents: number | null;
  status: string;
  blocklistNote: string | null;
}

// ---------------------------------------------------------------------------
// Write payloads — mirror the three distinct endpoint contracts.
// ---------------------------------------------------------------------------

/** Financials patch as sent on a write. Money fields are DOLLARS here — the API
 *  converts to cents at its boundary (toCents). netProfit is intentionally
 *  omitted: it is derived server-side and must never be client-sent. */
export interface FinancialsInput {
  grossRate?: number | string;
  driverPay?: number | string;
  invoiceStatus?: string | null;
  dueDate?: string | null;
  /** Amount RECEIVED in wire dollars; converted to cents and required when becoming Paid.
   *  transition (the Mark-Paid capture step always sends it, prefilled to gross);
   *  rejected on a non-Paid row. Absent otherwise. */
  paidAmountCents?: number | string;
  paymentReference?: string | null;
}

/** POST /api/loads body. Full create payload from the IngestionSidebar form. */
export interface CreateLoadInput {
  customerName?: string | null;
  /** Broker email parsed off the rate-con (Phase 1a delivery gap) — the route
   *  threads it into resolveCustomerId; never written to the Load row itself. */
  brokerEmail?: string | null;
  origin?: string | null;
  destination?: string | null;
  /** Present only when promoting a permanently geocoded Trip candidate. */
  tripLocationReceipts?: { pickup: string; delivery: string };
  loadId?: string | null;
  loadNumber?: string | null;
  status?: string | null;
  paymentTerms?: string | null;
  driverId?: string | null;
  driverAssigned?: string | null;
  carrierName?: string | null;
  vehicleInfo?: string | null;
  vin?: string | null;
  schemaVersion?: 2;
  declaredVehicleCount?: number;
  vehicles?: Array<{
    vehicleInfo?: string | null;
    rawVin?: string | null;
    vin?: string | null;
    vehicleType?: string | null;
    vehicleColor?: string | null;
    vehicleWeight?: string | null;
    vehicleDimensions?: string | null;
    vehicleLotNumber?: string | null;
  }>;
  /** Required when intentionally saving fewer vehicle rows than the linked
   * rate confirmation declared or parsed. */
  vehicleRemovalReason?: string | null;
  sourceReviewReason?: string;
  vehicleCount?: number;
  /** YYYY-MM-DD. The route coerces string→Date; an invalid string is silently
   *  dropped server-side (Invalid-Date guard), not a 400. */
  pickupDate?: string | null;
  /** YYYY-MM-DD. These three + originAddress/destinationAddress/carrierMC/
   *  specialInstructions below were already forwarded by the form (and already
   *  persist server-side — loadCreateSchema/create.ts have carried them since
   *  the ingestion-completeness sweep) but were missing from this interface, so
   *  the form had to `as CreateLoadInput`-cast its submit payload to compile.
   *  Declaring them here is a type-honesty fix, not a behavior change. */
  deliveryDate?: string | null;
  promisedDeliveryDate?: string | null;
  distanceMiles?: number | string | null;
  originAddress?: string | null;
  destinationAddress?: string | null;
  carrierMC?: string | null;
  specialInstructions?: string | null;
  /** OWNER RULE (locked): "BILL" | "COD" — an explicit operator choice on
   *  create (loadFormSchema.paymentMethod). Omission preserves the DB default
   *  (BILL); the Telegram bot path never sends this and keeps working unchanged. */
  paymentMethod?: "BILL" | "COP" | "COD";
  collectionAmountCents?: number | null;
  collectionPayer?: string | null;
  collectionInstrument?: string | null;
  sourceDocumentKey?: string | null;
  contentHash?: string | null;
  grossRate?: number | string;
  invoiceStatus?: string | null;
  financials?: FinancialsInput | null;
}

/** PUT /api/loads body. Always carries `id`; everything else is a partial patch
 *  (status-only, financials-only, driverId-only, notes-only — same single PUT
 *  the five old handlers shared). */
export interface UpdateLoadInput {
  id: string;
  status?: string;
  customerName?: string | null;
  brokerEmail?: string | null;
  origin?: string | null;
  destination?: string | null;
  loadId?: string | null;
  loadNumber?: string | null;
  paymentTerms?: string | null;
  driverId?: string | null;
  driverAssigned?: string | null;
  carrierName?: string | null;
  carrierMC?: string | null;
  additionalNotes?: string | null;
  specialInstructions?: string | null;
  vehicleInfo?: string | null;
  vin?: string | null;
  /** YYYY-MM-DD. Same route coercion as create (invalid silently dropped).
   *  Backs the Week Board drag-to-reschedule: drag across day columns = a
   *  pickupDate patch through this same optimistic+undo mutation. */
  pickupDate?: string | null;
  deliveryDate?: string | null;
  promisedDeliveryDate?: string | null;
  distanceMiles?: number | string | null;
  milesSource?: "stated" | "manual";
  originAddress?: string | null;
  destinationAddress?: string | null;
  vehicleCount?: number | string;
  contentHash?: string | null;
  /** OWNER RULE (locked): "BILL" | "COD" — the load-drawer method select patches
   *  this. The route re-validates via loadUpdateSchema's z.enum. */
  paymentMethod?: "BILL" | "COP" | "COD";
  collectionAmountCents?: number | null;
  collectionPayer?: string | null;
  collectionInstrument?: string | null;
  financials?: FinancialsInput;
  /** Internal: marks an Undo replay. Stripped before the request; suppresses
   *  the "Saved — Undo" toast so undoing can't offer an undo-of-undo chain. */
  __undo?: boolean;
}

/**
 * PUT /api/loads returns canonical scalar columns plus Financials, but omits
 * the joined Order/Driver/Customer/Fleet relations present on GET /api/loads.
 */
export type LoadUpdateResult = Partial<Load> & Pick<Load, "id">;
