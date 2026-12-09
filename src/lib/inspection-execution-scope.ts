import { z } from "zod";

const executionId = z.string().trim().min(1).max(191);

/**
 * Durable authority carried by an inspection token and copied onto the signed
 * phase. It is server-minted: no public inspection route accepts this object
 * from the capture client.
 */
export const inspectionExecutionScopeSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("Direct"),
      driverId: executionId,
      loadId: executionId,
      vehicleId: executionId,
    })
    .strict(),
  z
    .object({
      kind: z.literal("Trip"),
      driverId: executionId,
      loadId: executionId,
      vehicleId: executionId,
      tripId: executionId,
      stopId: executionId,
      movementId: executionId,
    })
    .strict(),
]);

export type InspectionExecutionScope = z.infer<
  typeof inspectionExecutionScopeSchema
>;

export function parseInspectionExecutionScope(
  value: unknown
): InspectionExecutionScope | null {
  const parsed = inspectionExecutionScopeSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function directInspectionExecutionScope(input: {
  driverId: string;
  loadId: string;
  vehicleId: string;
}): InspectionExecutionScope {
  return inspectionExecutionScopeSchema.parse({ kind: "Direct", ...input });
}

export function tripInspectionExecutionScope(input: {
  driverId: string;
  loadId: string;
  vehicleId: string;
  tripId: string;
  stopId: string;
  movementId: string;
}): InspectionExecutionScope {
  return inspectionExecutionScopeSchema.parse({ kind: "Trip", ...input });
}

export function sameInspectionExecutionScope(
  left: InspectionExecutionScope,
  right: InspectionExecutionScope
): boolean {
  if (
    left.kind !== right.kind ||
    left.driverId !== right.driverId ||
    left.loadId !== right.loadId ||
    left.vehicleId !== right.vehicleId
  ) {
    return false;
  }
  if (left.kind === "Direct" || right.kind === "Direct") {
    return left.kind === "Direct" && right.kind === "Direct";
  }
  return (
    left.tripId === right.tripId &&
    left.stopId === right.stopId &&
    left.movementId === right.movementId
  );
}
