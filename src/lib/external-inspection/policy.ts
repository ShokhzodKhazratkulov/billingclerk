import { parseExternalInspectionPolicy, type ExternalInspectionPolicy } from "./contract";
import { inspectionProvider } from "./providers";

export function resolveCustomerInspectionPolicy(input: {
  storedPolicy: unknown;
  customerProviderId: string | null;
  externalReference: string | null;
  capableClient: boolean;
  unstarted: boolean;
  now: Date;
}): ExternalInspectionPolicy | null {
  if (input.storedPolicy !== null && input.storedPolicy !== undefined) {
    return parseExternalInspectionPolicy(input.storedPolicy);
  }
  if (!input.capableClient || !input.unstarted) return null;
  const provider = inspectionProvider(input.customerProviderId);
  if (!provider) return null;
  return {
    mode: "external", version: 1, providerId: provider.id,
    requiredPhases: ["Pickup", "Delivery"], externalReference: input.externalReference,
    source: "customer", resolvedAt: input.now.toISOString(),
  };
}

/** Exemptions may never be changed beneath evidence or physical work. */
export function mayConfigureLoadInspection(input: {
  status: string; workflowState: string | null; commandCount: number;
  inspectionCount: number; activeTripCount: number;
}): boolean {
  return input.status === "Pending" &&
    (input.workflowState === null || input.workflowState === "Assigned") &&
    input.commandCount === 0 && input.inspectionCount === 0 && input.activeTripCount === 0;
}
