import { z } from "zod";
import {
  GMAIL_INPUT_LIMITS,
  GMAIL_SEND_MODES,
} from "@/lib/gmail/types";

const cleanId = z
  .string()
  .min(1)
  .max(GMAIL_INPUT_LIMITS.id)
  .regex(/^[a-zA-Z0-9_-]+$/);
export const gmailEmailAddressSchema = z
  .email()
  .max(GMAIL_INPUT_LIMITS.emailAddress);
const safeHeader = z.string().regex(/^[^\r\n]*$/, "Header contains a newline");

export const gmailConnectionIdSchema = cleanId;
export const gmailResourceIdSchema = cleanId;

export const gmailSendSchema = z
  .object({
    connectionId: cleanId,
    requestId: z.uuid().optional(),
    mode: z.enum(GMAIL_SEND_MODES).optional(),
    to: z
      .array(gmailEmailAddressSchema)
      .min(1)
      .max(GMAIL_INPUT_LIMITS.recipientsPerField),
    cc: z
      .array(gmailEmailAddressSchema)
      .max(GMAIL_INPUT_LIMITS.recipientsPerField)
      .default([]),
    subject: z.string().trim().min(1).max(GMAIL_INPUT_LIMITS.subject),
    body: z.string().min(1).max(GMAIL_INPUT_LIMITS.body),
    bodyHtml: z.string().max(GMAIL_INPUT_LIMITS.bodyHtml).optional(),
    includeSignature: z.boolean().default(false),
    confirmed: z.boolean().default(false),
    threadId: cleanId.optional(),
    inReplyTo: safeHeader.max(GMAIL_INPUT_LIMITS.inReplyTo).optional(),
    references: safeHeader.max(GMAIL_INPUT_LIMITS.references).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const mode = value.mode ?? (value.threadId ? "Reply" : "New");
    const isReply = mode === "Reply" || mode === "ReplyAll";
    if (isReply && !value.threadId) {
      context.addIssue({
        code: "custom",
        path: ["threadId"],
        message: "Replies require a Gmail thread",
      });
    }
    if (
      !isReply &&
      (value.threadId !== undefined ||
        value.inReplyTo !== undefined ||
        value.references !== undefined)
    ) {
      context.addIssue({
        code: "custom",
        path: ["mode"],
        message: "New and forwarded email cannot carry reply threading",
      });
    }
  });

export const gmailSyncSchema = z
  .object({
    connectionId: cleanId,
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    continuation: z
      .string()
      .min(1)
      .max(GMAIL_INPUT_LIMITS.syncContinuation)
      .optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.from && value.to && value.from > value.to) {
      context.addIssue({
        code: "custom",
        path: ["to"],
        message: "End date must be on or after start date",
      });
    }
  });

const gmailThreadAiSchema = z
  .object({
    connectionId: cleanId,
    action: z.enum([
      "thread-assist",
      "analyze",
      "customer-update",
    ]),
    threadId: cleanId,
  })
  .strict();

const gmailDialogueAiSchema = z
  .object({
    connectionId: cleanId,
    action: z.literal("dialogue"),
    threadId: cleanId,
    prompt: z.string().trim().min(1).max(GMAIL_INPUT_LIMITS.aiPrompt),
  })
  .strict();

const gmailDocumentAuditAiSchema = z
  .object({
    connectionId: cleanId,
    action: z.literal("document-audit"),
    messageId: cleanId,
    attachmentId: cleanId,
  })
  .strict();

const gmailPolishAiSchema = z
  .object({
    connectionId: cleanId,
    action: z.literal("polish"),
    subject: z.string().max(GMAIL_INPUT_LIMITS.subject).optional(),
    body: z.string().trim().min(1).max(GMAIL_INPUT_LIMITS.body),
    tone: z.enum(["concise", "professional", "warm"]),
  })
  .strict();

export const gmailAiSchema = z.discriminatedUnion("action", [
  gmailThreadAiSchema,
  gmailDialogueAiSchema,
  gmailDocumentAuditAiSchema,
  gmailPolishAiSchema,
]);
