import type {
  ExternalInspectionPolicy, ExternalInspectionVehicleIdentity,
} from '@billingclerk/shared/external-inspection/contract';

/** Dismissal follows the inspection subject across screens for this app session. */
export function externalInspectionPromptKey(input: {
  authenticationKey: string | null;
  loadId: string;
  policy: ExternalInspectionPolicy;
  vehicleIdentities: readonly ExternalInspectionVehicleIdentity[];
}): string {
  const { policy } = input;
  return JSON.stringify([
    input.authenticationKey, input.loadId,
    policy.mode, policy.version, policy.providerId, policy.requiredPhases,
    policy.externalReference, policy.source, policy.resolvedAt,
    [...input.vehicleIdentities].sort((left, right) => left.id.localeCompare(right.id))
      .map(({ id, vin }) => [id, vin]),
  ]);
}

export function createExternalInspectionPromptLedger() {
  const prompted = new Set<string>();
  return {
    claim(key: string): boolean {
      if (prompted.has(key)) return false;
      prompted.add(key);
      // Bound session memory; a retired entry remains available in the follow-up list.
      if (prompted.size > 1000) prompted.delete(prompted.values().next().value!);
      return true;
    },
  };
}

export const externalInspectionPrompts = createExternalInspectionPromptLedger();
