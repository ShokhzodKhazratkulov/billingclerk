/**
 * Request-body schemas for the P4 invoice-lifecycle action routes
 * (/api/invoices/resend | call | void). Split out of validation.ts under the
 * LOC ratchet — same conventions: .strict() bodies, bounded strings, and
 * cross-field rules expressed in the schema (not the route) so a hand-crafted
 * request can't sneak past what the dialog UI enforces.
 */
import { z } from "zod";

export const invoiceResendSchema = z.object({ loadId: z.string().trim().min(1).max(128), requestId: z.string().uuid() }).strict();
export const invoiceCallLogSchema = z.object({ loadId: z.string().trim().min(1).max(128), note: z.string().trim().min(1).max(500), outcome: z.enum(["promise-to-pay", "dispute", "no-answer"]).optional(), promisedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).strict().superRefine((value, ctx) => { if (value.outcome === "promise-to-pay" && !value.promisedDate) ctx.addIssue({ code: "custom", path: ["promisedDate"], message: "promisedDate is required for a promise-to-pay" }); if (value.outcome !== "promise-to-pay" && value.promisedDate) ctx.addIssue({ code: "custom", path: ["promisedDate"], message: "promisedDate is only allowed for a promise-to-pay" }); });
export const invoiceVoidSchema = z.object({ expectedInvoiceNumber: z.string().trim().min(1).max(128).nullable(), loadId: z.string().trim().min(1).max(128), reason: z.string().trim().min(1).max(300) }).strict();
export const invoiceEmailPreviewQuerySchema = z.object({ loadId: z.string().trim().min(1).max(128) }).strict();
