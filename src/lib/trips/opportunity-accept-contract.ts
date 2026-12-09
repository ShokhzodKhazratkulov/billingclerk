/** Strict client/server contract for accepting one reviewed Trip opportunity. */
import { z } from "zod";
import { tripLoadMutationSchema } from "./contract";

export const tripOpportunityAcceptSchema = tripLoadMutationSchema
  .omit({ reason: true })
  .extend({ sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/) })
  .strict();

export type TripOpportunityAcceptInput = z.infer<typeof tripOpportunityAcceptSchema>;
