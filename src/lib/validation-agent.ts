import { z } from "zod";

/** Query params for GET /api/qbo/expenses. */
export const expenseSummaryQuerySchema = z
  .object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "from must be YYYY-MM-DD").optional(),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "to must be YYYY-MM-DD").optional(),
  })
  .refine((value) => !(value.from && value.to) || value.from <= value.to, {
    message: "`from` must be on or before `to`",
    path: ["from"],
  });

/** Body for POST /api/agent-actions/[id]/decide. */
export const agentActionDecideSchema = z.object({
  decision: z.enum(["approve", "dismiss"]),
  // Prose/subject overrides are the entire edit surface. Money, recipient,
  // level, and canonical invoice-table fields remain server-owned.
  editedPayload: z
    .object({
      subjectOverride: z.string().max(200).optional(),
      proseOpeningOverride: z.string().max(2000).optional(),
      proseClosingOverride: z.string().max(2000).optional(),
      note: z.string().max(2000).optional(),
    })
    .strict()
    .optional(),
});

/** Body for POST /api/verify-agent/[id]/decide. */
export const verifyActionDecideSchema = z
  .object({ decision: z.enum(["acknowledge", "dismiss"]) })
  .strict();

/** Body for POST /api/recon-agent/evidence. */
export const reconEvidenceIntakeSchema = z
  .object({
    text: z
      .string()
      .trim()
      .min(1, "text is required")
      .max(50_000, "text too long (max 50k chars)"),
  })
  .strict();

/** Body for POST /api/recon-agent/[id]/decide. */
export const reconActionDecideSchema = z
  .object({
    decision: z.enum(["approve", "acknowledge", "dismiss", "link_payer"]),
    // link_payer only. The route verifies this target belongs to the org.
    customerId: z.string().min(1).max(64).optional(),
  })
  .strict();

/** Body for POST /api/agent-actions/bulk-dismiss. */
export const bulkDismissSchema = z
  .object({
    ids: z.array(z.string().min(1)).min(1, "at least one id").max(100, "max 100 ids"),
  })
  .strict();

/** Body for POST /api/recon-agent/noise. */
export const reconNoiseSenderSchema = z
  .object({ sender: z.string().min(1, "sender is required").max(320) })
  .strict();

const AUTONOMY_GATE_MESSAGE =
  "autonomy above draft-only requires the §4.4 gate; see na-policy-v1 (signed 2026-08-04, effective auto-send ceiling 0)";

/** Body for the AR agent settings partial update. */
export const arAgentConfigSchema = z.object({
  enabled: z.boolean().optional(),
  autonomy: z.literal("draft-only", { message: AUTONOMY_GATE_MESSAGE }).optional(),
  maxAutoSendsPerDay: z.number().int().nonnegative().optional(),
  maxPerBrokerPerDay: z.number().int().nonnegative().optional(),
});
