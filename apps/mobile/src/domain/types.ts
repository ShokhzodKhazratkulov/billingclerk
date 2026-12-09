import type { ExternalInspectionPolicy } from "@billingclerk/shared/external-inspection/contract";
import type {
  DriverWorkflowCommand,
  DriverWorkflowView,
} from '@billingclerk/shared/mobile/workflow-contract';

export const APP_ROLES = [
  'owner',
  'admin',
  'dispatcher',
  'accountant',
  'driver',
  'readonly',
] as const;

export type AppRole = (typeof APP_ROLES)[number];
export type Cents = number & { readonly __brand: 'Cents' };

export interface MobileCapabilitySet {
  capabilities: string[];
}

export interface MobileProfile extends MobileCapabilitySet {
  id: string;
  name: string;
  email: string;
  organizationId: string;
  organizationName: string;
  role: AppRole;
  driverId: string | null;
  driverAvailability: {
    status: 'Available' | 'OnLoad' | 'OffDuty';
    note: string | null;
    updatedAt: string | null;
  } | null;
  mapboxPublicToken?: string | null;
}

/** What the driver reported about one vehicle, and what dispatch did about it. */
export interface MobileVehicleException {
  id: string;
  vehicleId: string | null;
  code: string | null;
  status: string;
  summary: string;
  reportedAt: string;
  /** Set once the office authorized finishing the load without this vehicle.
   *  It is the ONLY thing that releases the evidence gate for a car that is not
   *  physically there, and a driver can never set it. */
  waivedAt: string | null;
  waiveReason: string | null;
}

export interface MobileVehicle {
  id: string;
  vehicleInfo: string | null;
  /** The whole 17 characters, sent to every role including drivers. Null only
   *  when the vehicle row itself has no VIN (`Vehicle.rawVin` is optional in
   *  the schema), or on a snapshot cached by a build older than 7985f22, when
   *  the server did redact it. The one surface that must not show it is the
   *  observed-VIN capture sheet — enforced in the client by
   *  `src/components/vin-capture-blindness.test.ts`, not by the wire. */
  rawVin: string | null;
  vehicleColor: string | null;
  /** The yard's identifier — enough to walk up to the right car, far short of
   *  the 17 characters the server checks. Visible to every role. */
  vinLast6: string | null;
  /** The newest vehicle-level exception on this car, if any. Optional because a
   *  snapshot cached before the field existed will not carry it. */
  exception?: MobileVehicleException | null;
}

export interface MobileLoad {
  cargoInspectionPolicy?: ExternalInspectionPolicy | null;
  paymentMethod?: string;
  collectionStage?: "Pickup" | "Delivery" | null;
  collectionPayer?: string | null;
  collectionInstrument?: string | null;
  id: string;
  loadNumber: string | null;
  status: string;
  origin: string;
  destination: string;
  originAddress: string | null;
  destinationAddress: string | null;
  originContact: string | null;
  destinationContact: string | null;
  /** Server-geocoded lane endpoints (#326); null until the load geocodes. */
  originLat: number | null;
  originLng: number | null;
  destLat: number | null;
  destLng: number | null;
  pickupDate: string | null;
  deliveryDate: string | null;
  promisedDeliveryDate: string | null;
  vehicleInfo: string | null;
  vehicleColor: string | null;
  vehicleType: string | null;
  /** Every role; see `MobileVehicle.rawVin`. */
  vin: string | null;
  vinLast6: string | null;
  vehicles: MobileVehicle[];
  customerName: string;
  pickupNotes: string | null;
  deliveryNotes: string | null;
  specialInstructions: string | null;
  delayReason: string | null;
  driver: { id: string; name: string; phone: string | null } | null;
  isCod: boolean;
  driverPayCents: Cents | null;
  codAmountCents: Cents | null;
  grossRateCents: Cents | null;
  invoiceStatus: string | null;
  dueDate: string | null;
  paidAmountCents: Cents | null;
  /** The newest inspection on the load. Kept for surfaces that only ever ask
   *  "has anything been inspected"; it cannot answer which VEHICLE still needs
   *  evidence, which is what `inspections` is for. */
  inspection: MobileInspectionSummary | null;
  /** Every non-voided inspection on the load, one per vehicle. Optional because
   *  a cached snapshot written before this field existed will not carry it. */
  inspections?: MobileInspectionSummary[];
  /** Exceptions about the LOAD rather than a car on it — the ones that hold the
   *  whole stop and have no vehicle row to hang on. Before this existed the
   *  server dropped them at the query, so a driver saw a load refuse to advance
   *  with nothing on screen naming why. Optional for a snapshot cached before
   *  the field existed. */
  loadExceptions?: MobileLoadException[];
  workflow: DriverWorkflowView;
}

/** A load-level exception. No `vehicleId` by construction — that is the whole
 *  distinction from `MobileVehicleException`. */
export interface MobileLoadException {
  id: string;
  code: string | null;
  status: string;
  summary: string;
  reportedAt: string;
  /** Set once the office released the load past this exception. */
  waivedAt: string | null;
  waiveReason: string | null;
}

export type InspectionPhase = 'Pickup' | 'Delivery';

export interface MobileInspectionSummary {
  id: string;
  status: string;
  vehicleId?: string | null;
  pickupSignedAt: string | null;
  deliverySignedAt: string | null;
}

export interface MobileDriver {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  truckNumber: string | null;
  type: string;
  status: string;
  trailerType: string | null;
  operableOnly: boolean;
  unitCount: number | null;
  weeklyCarCapacity: number | null;
  availabilityStatus: 'Available' | 'OnLoad' | 'OffDuty';
  availabilityNote: string | null;
  availabilityUpdatedAt: string | null;
}

export interface OperationsMessage {
  id: string;
  authorUserId: string;
  authorDriverId: string | null;
  authorRole: string;
  authorName: string;
  body: string;
  createdAt: string;
}

export interface OperationsConversation {
  id: string;
  loadId: string | null;
  loadNumber: string | null;
  driverId: string;
  driverName: string;
  subject: string;
  lastMessageAt: string | null;
  messages: OperationsMessage[];
}

export interface OperationsException {
  id: string;
  loadId: string;
  driverId: string | null;
  category: string;
  severity: 'Low' | 'Medium' | 'High' | 'Critical';
  summary: string;
  status: 'Open' | 'Acknowledged' | 'Resolved';
  reportedAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  /** Set when the exception is about ONE assigned vehicle rather than the load.
   *  Only these can be waived — releasing a load-level issue releases nothing. */
  vehicleId: string | null;
  code: string | null;
  /** The office authorization that lets the stop finish without this vehicle. */
  waivedAt: string | null;
  waiveReason: string | null;
  load: { loadNumber: string | null; origin: string; destination: string };
  driver: { name: string } | null;
}

export interface DriverLocationShare {
  id: string;
  loadId: string;
  driverId: string;
  status: string;
  consentedAt: string;
  lastCheckinAt: string | null;
  load: {
    loadNumber: string | null;
    origin: string;
    destination: string;
    checkins: {
      lat: number | null;
      lng: number | null;
      accuracy: number | null;
      createdAt: string;
    }[];
  };
  driver: { name: string };
}

export interface OperationsActivityEvent {
  id: string;
  kind: 'audit' | 'exception' | 'location' | 'message' | 'workflow';
  label: string;
  detail: string | null;
  actor: string | null;
  createdAt: string;
}

// `AnyWorkflowCommand` and `CompositeWorkflowCommand` were re-exported here.
// Both are retired with the composite itself: there is one command family now,
// and a type named "any of them" that means "the only one" invites the next
// author to look for the other.
export type { DriverWorkflowCommand, DriverWorkflowView };

/**
 * Stable identity for a dashboard metric, independent of its display copy.
 *
 * Screens that pull one metric out of the list MUST match on this, never on
 * `label`. A label is copy and will be rewritten; a screen matching on copy
 * silently falls back to a placeholder the moment the wording changes, which is
 * how the driver's assigned pay became an em dash on the Today screen.
 */
export type DashboardMetricKey =
  | 'ops.activeLoads'
  | 'ops.atRisk'
  | 'ops.delivered'
  | 'ops.visibleLoads'
  | 'accountant.readyToInvoice'
  | 'accountant.grossValue'
  | 'accountant.overdueValue'
  | 'accountant.cod'
  | 'driver.activeLoads'
  | 'driver.pay'
  | 'driver.cod';

export interface DashboardMetric {
  key: DashboardMetricKey;
  label: string;
  /** The same fact said in the width a three-up fact strip actually has.
   *  It exists so a compact surface never has to invent its own wording: the
   *  Today strip called this number "Assigned pay" while the metric called it
   *  "Active load pay", which are different claims about the same money. */
  shortLabel: string;
  value: string;
  detail: string;
  // 'info' (not 'action' — see signal-card.tsx's Tone, 2026-08-17
  // color-contract phase 1): SignalCard's rendering, not a real action
  // affordance. actionBlue never paints a card fill.
  tone: 'default' | 'info' | 'success' | 'warning' | 'danger';
}

export interface TeamMember {
  id: string;
  name: string;
  role: string;
  status: 'active' | 'attention' | 'offline';
  detail: string;
}
