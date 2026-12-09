import type { MobileTripWorkTrip } from '@billingclerk/shared/mobile/trip-work-contract';
import { collectionReportMatchesStage } from '@billingclerk/shared/collection-method';
import { isFinalLoadDeliveryMovement } from '@billingclerk/shared/mobile/trip-cod-eligibility';
import type { InspectionTripScope } from '@/inspection/store-types';
import type { CodPromptResponse } from '@/lib/schemas';

export type TripCodPrompt = CodPromptResponse['prompt'];

/** A previous report stays visible, but cannot authorize another driver's stop. */
export function collectionPromptConflict(
  prompt: TripCodPrompt,
  expectedDriverId: string | null,
  scope: InspectionTripScope | null,
): string | null {
  const report = prompt.existing;
  if (!report) return null;
  if (!expectedDriverId || report.driverId !== expectedDriverId) {
    return 'Another driver reported collection on this load. Contact dispatch to reconcile it before collecting or replacing the report.';
  }
  if (!collectionReportMatchesStage(prompt.paymentMethod ?? 'COD', report, prompt.collectionStage ?? 'Delivery')) {
    return 'This load already has a report for a different collection stage. Contact dispatch to reconcile it before collecting again.';
  }
  const scopeMatches = scope
    ? report.tripScope?.tripId === scope.tripId &&
      report.tripScope.stopId === scope.stopId &&
      report.tripScope.movementId === scope.movementId
    : report.tripScope === null;
  return scopeMatches ? null : 'This load already has a report for another stop or assignment. Contact dispatch to reconcile it before collecting again.';
}

/**
 * A complete or malformed Trip route may consume only its exact `/work`
 * projection. The generic load-only finance response is authority for Direct
 * work only; it can never heal a stale/wrong Trip movement deep link.
 */
export function codPromptForRoute(input: {
  routeScopePresent: boolean;
  routeScopeInvalid: boolean;
  snapshotPrompt: TripCodPrompt | null;
  genericPrompt: TripCodPrompt | null;
}): TripCodPrompt | null {
  if (input.routeScopeInvalid) return null;
  return input.routeScopePresent ? input.snapshotPrompt : input.genericPrompt;
}

/**
 * Builds the same COD prompt from the authenticated `/work` snapshot when the
 * dedicated finance read cannot be reached. Every identifier is reauthorized
 * against the exact Trip movement; a partial or cross-load deep link produces
 * no prompt instead of falling back to a load-wide money action.
 */
export function tripCodPrompt(
  trip: MobileTripWorkTrip,
  loadId: string,
  scope: InspectionTripScope,
  canReport: boolean,
  expectedDriverId: string | null,
): TripCodPrompt | null {
  if (trip.id !== scope.tripId) return null;
  const load = trip.loads.find((candidate) => candidate.id === loadId);
  if (!load?.cod.required || !load.assignmentMatchesTripDriver) return null;
  const stage = load.cod.collectionStage ?? "Delivery";
  const movement = trip.movements.find(
    (candidate) => candidate.id === scope.movementId
  );
  if (
    !movement ||
    movement.loadId !== loadId ||
    (stage === "Pickup" ? movement.pickupStopId : movement.deliveryStopId) !== scope.stopId ||
    !isFinalLoadDeliveryMovement({
      stage,
      movementId: movement.id,
      loadId,
      movements: trip.movements,
    })
  ) {
    return null;
  }
  const existing = load.cod.collection;
  const prompt: TripCodPrompt = {
    loadId,
    loadNumber: load.loadNumber,
    customerName: load.customerName,
    isCod: true,
    maxCollectibleCents: load.cod.amountDueCents,
    paymentMethod: load.cod.paymentMethod,
    collectionStage: stage,
    payer: load.cod.payer,
    acceptedInstrument: load.cod.instrument,
    existing: existing
      ? {
          loadId,
          loadNumber: load.loadNumber,
          driverId: existing.driverId,
          amountCents: existing.amountCents,
          outcome: existing.outcome,
          note: existing.note,
          collectedOn: existing.collectedOn,
          reportedAt: existing.reportedAt,
          acknowledged: existing.acknowledgedAt !== null,
          tripScope: existing.tripScope,
          collectionStage: existing.collectionStage,
          paymentInstrument: existing.paymentInstrument,
          paymentReference: existing.paymentReference,
          collectedAt: existing.collectedAt,
          reviewedByUserId: existing.reviewedByUserId,
          reviewNote: existing.reviewNote,
        }
      : null,
    canReport: canReport && expectedDriverId !== null,
  };
  if (collectionPromptConflict(prompt, expectedDriverId, scope)) prompt.canReport = false;
  return prompt;
}
