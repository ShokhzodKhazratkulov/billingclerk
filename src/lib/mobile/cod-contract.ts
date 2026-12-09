/**
 * Client-safe COD field-report contract — Phase 7 slice 3.
 *
 * ZERO SERVER IMPORTS (C-8). `cod-outcome.ts` is already a pure helper module
 * with no server dependencies, so the shared outcome vocabulary is safe to
 * re-export to native code from here.
 *
 * SCOPE: this describes a driver's ATTESTATION of cash collected at delivery.
 * It is evidence for the office's settlement review, never a settlement
 * decision. Nothing in this contract writes a SettlementLine or moves money.
 */
import type { Cents } from "@/lib/money";
import type { CollectionStage } from "@/lib/collection-method";
import type { CodOutcome } from "@/lib/cod-outcome";

export type { CodOutcome };

export interface MobileCodTripScope {
  tripId: string;
  stopId: string;
  movementId: string;
}

/** One COD field report. */
export interface MobileCodCollection {
  loadId: string;
  loadNumber: string | null;
  driverId: string;
  /** Cents the driver attests to collecting. 0 is VALID — "collected nothing"
   *  is a real reportable outcome, distinct from never having reported. */
  amountCents: Cents;
  outcome: CodOutcome;
  note: string | null;
  /** Day-grain UTC string (YYYY-MM-DD), never a Date. */
  collectedOn: string;
  reportedAt: string;
  /** Office review of this exact attestation; never proof of a posted payment. */
  acknowledged: boolean;
  requestId?: string | null;
  collectionStage?: CollectionStage;
  collectionDueCents?: Cents | null;
  paymentInstrument?: string | null;
  paymentReference?: string | null;
  collectedAt?: string | null;
  reviewedByUserId?: string | null;
  reviewNote?: string | null;
  /** Exact Trip delivery authority, or null for explicitly Direct evidence. */
  tripScope: MobileCodTripScope | null;
}

/** What the driver needs to file a report on one load. */
export interface MobileCodPrompt {
  loadId: string;
  loadNumber: string | null;
  customerName: string | null;
  isCod: boolean;
  /** Contractual amount due, rechecked on write. Null means unconfirmed. */
  maxCollectibleCents: Cents | null;
  paymentMethod?: string;
  collectionStage?: CollectionStage | null;
  payer?: string | null;
  acceptedInstrument?: string | null;
  /** The existing report, when this load has already been attested. */
  existing: MobileCodCollection | null;
  /** Whether THIS actor may file or amend the report. Server-decided. */
  canReport: boolean;
}
