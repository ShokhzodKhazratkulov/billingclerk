/** Actual, office-reviewed files may satisfy document gates; an attestation never does. */
import { z } from "zod";
import { inspectionProviderIdSchema, parseExternalInspectionPolicy, sameVehicleScope,
  externalInspectionVehicleIdentitySchema, sameVehicleIdentities, type ExternalInspectionVehicleIdentity } from "./contract";

export const EXTERNAL_DOCUMENT_CODES = ["signed-bol", "pod", "inspection-complete"] as const;
export const externalDocumentCodeSchema = z.enum(EXTERNAL_DOCUMENT_CODES);
export const externalDocumentReviewSchema = z.object({
  version: z.literal(1), policyVersion: z.literal(1), providerId: inspectionProviderIdSchema,
  loadId: z.string().min(1), documentId: z.string().min(1),
  vehicleIds: z.array(z.string()), phases: z.array(z.enum(["Pickup", "Delivery"])).min(1),
  vehicleIdentities: z.array(externalInspectionVehicleIdentitySchema),
  codes: z.array(externalDocumentCodeSchema).min(1),
  reviewedAt: z.string().datetime(), reviewedById: z.string().min(1),
}).strict();
export type ExternalDocumentReview = z.infer<typeof externalDocumentReviewSchema>;
export const externalDocumentReviewInputSchema = z.object({
  loadId: z.string().min(1).max(191), documentId: z.string().min(1).max(191),
  providerId: inspectionProviderIdSchema, vehicleIds: z.array(z.string().min(1).max(191)).max(100),
  vehicleIdentities: z.array(externalInspectionVehicleIdentitySchema).max(100),
  phases: z.array(z.enum(["Pickup", "Delivery"])).min(1).max(2),
  codes: z.array(externalDocumentCodeSchema).min(1).max(3),
  reason: z.string().trim().min(1).max(1000),
}).strict().superRefine((value, ctx) => {
  if (new Set(value.vehicleIds).size !== value.vehicleIds.length || new Set(value.phases).size !== value.phases.length || new Set(value.codes).size !== value.codes.length) {
    ctx.addIssue({ code: "custom", message: "Document scope must not contain duplicates." });
  }
  if ((value.codes.includes("signed-bol") || value.codes.includes("inspection-complete")) && value.phases.length !== 2) {
    ctx.addIssue({ code: "custom", message: "A complete BOL or inspection record must cover pickup and delivery." });
  }
  if (value.codes.includes("pod") && !value.phases.includes("Delivery")) {
    ctx.addIssue({ code: "custom", message: "Proof of delivery must cover the delivery phase." });
  }
});

export function reviewedExternalInvoiceCodes(input: {
  loadId: string | undefined; policy: unknown; vehicleIds: readonly string[] | undefined;
  vehicleIdentities: readonly ExternalInspectionVehicleIdentity[] | undefined;
  documents: readonly { id?: string; kind?: string | null; externalInspectionEvidence?: unknown }[];
}): (typeof EXTERNAL_DOCUMENT_CODES)[number][] {
  const policy = parseExternalInspectionPolicy(input.policy);
  if (!policy || !input.loadId || input.vehicleIds === undefined || input.vehicleIdentities === undefined) return [];
  const found = new Set<(typeof EXTERNAL_DOCUMENT_CODES)[number]>();
  for (const document of input.documents) {
    if (document.kind !== "evidence") continue;
    const parsed = externalDocumentReviewSchema.safeParse(document.externalInspectionEvidence);
    if (!parsed.success) continue;
    const review = parsed.data;
    if (review.providerId !== policy.providerId || review.policyVersion !== policy.version ||
        review.loadId !== input.loadId || review.documentId !== document.id ||
        !sameVehicleScope(review.vehicleIds, input.vehicleIds) || !sameVehicleIdentities(review.vehicleIdentities, input.vehicleIdentities)) continue;
    for (const code of review.codes) {
      const phases = code === "pod" ? ["Delivery"] : ["Pickup", "Delivery"];
      if (phases.every((phase) => review.phases.includes(phase as "Pickup" | "Delivery"))) found.add(code);
    }
  }
  return EXTERNAL_DOCUMENT_CODES.filter((code) => found.has(code));
}
