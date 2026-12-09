import { z } from "zod";
import { gmailEmailAddressSchema } from "@/lib/gmail/validation";
import { GMAIL_CUSTOMER_UPDATE_INTERVALS } from "@/lib/gmail/customer-update-types";
import { GMAIL_INPUT_LIMITS } from "@/lib/gmail/types";

const cleanId = z
  .string()
  .min(1)
  .max(GMAIL_INPUT_LIMITS.id)
  .regex(/^[a-zA-Z0-9_-]+$/);

export const gmailCustomerUpdateLoadIdSchema = cleanId;

export const gmailCustomerUpdatePolicySchema = z
  .object({
    gmailConnectionId: cleanId,
    enabled: z.boolean(),
    toAddresses: z
      .array(gmailEmailAddressSchema)
      .min(1)
      .max(GMAIL_INPUT_LIMITS.recipientsPerField),
    ccAddresses: z
      .array(gmailEmailAddressSchema)
      .max(GMAIL_INPUT_LIMITS.recipientsPerField)
      .default([]),
    intervalMinutes: z.union([
      z.literal(GMAIL_CUSTOMER_UPDATE_INTERVALS[0]),
      z.literal(GMAIL_CUSTOMER_UPDATE_INTERVALS[1]),
      z.literal(GMAIL_CUSTOMER_UPDATE_INTERVALS[2]),
      z.literal(GMAIL_CUSTOMER_UPDATE_INTERVALS[3]),
    ]),
    inTransitOnly: z.boolean().default(true),
    suppressWhenDelayed: z.boolean().default(true),
    includeLatestGps: z.boolean().default(true),
    attachRateConfirmations: z.boolean().default(false),
    settingsVersion: z.number().int().positive().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.toAddresses.length + value.ccAddresses.length > 25) {
      context.addIssue({
        code: "custom",
        path: ["ccAddresses"],
        message: "Use at most 25 total recipients",
      });
    }
    const seen = new Set<string>();
    for (const [field, values] of [
      ["toAddresses", value.toAddresses],
      ["ccAddresses", value.ccAddresses],
    ] as const) {
      values.forEach((address, index) => {
        const key = address.trim().toLowerCase();
        if (seen.has(key)) {
          context.addIssue({
            code: "custom",
            path: [field, index],
            message: "Each recipient may appear only once",
          });
        }
        seen.add(key);
      });
    }
  });

export const gmailCustomerUpdateResolutionSchema = z
  .object({
    deliveryId: cleanId,
    action: z.enum(["acknowledge-sent", "retry-anyway"]),
  })
  .strict();

export type GmailCustomerUpdatePolicyInput = z.infer<
  typeof gmailCustomerUpdatePolicySchema
>;

export function normalizeCustomerUpdateAddresses(
  addresses: readonly string[]
): string[] {
  return addresses.map((address) => address.trim());
}
