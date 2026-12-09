import { describe, expect, it } from "vitest";
import {
  gmailConnectionIdSchema,
  gmailResourceIdSchema,
  gmailSendSchema,
} from "@/lib/gmail/validation";

describe("Gmail route validation", () => {
  it("accepts bounded Google/Prisma identifiers and rejects garbage", () => {
    expect(gmailConnectionIdSchema.safeParse("cm123_ABC-def").success).toBe(true);
    expect(gmailResourceIdSchema.safeParse("18f4a_b-C").success).toBe(true);
    expect(gmailConnectionIdSchema.safeParse("x".repeat(201)).success).toBe(false);
    expect(gmailConnectionIdSchema.safeParse("../other-tenant").success).toBe(false);
    expect(gmailConnectionIdSchema.safeParse("mailbox@example.com").success).toBe(false);
  });

  it("rejects MIME header injection and malformed recipients", () => {
    const base = {
      connectionId: "connection-a",
      to: ["broker@example.com"],
      cc: [],
      subject: "Load update",
      body: "The driver arrived.",
    };
    expect(gmailSendSchema.safeParse(base).success).toBe(true);
    expect(
      gmailSendSchema.safeParse({
        ...base,
        inReplyTo: "<message@example.com>\r\nBcc: attacker@example.com",
      }).success
    ).toBe(false);
    expect(
      gmailSendSchema.safeParse({
        ...base,
        to: ["broker@example.com\r\nBcc: attacker@example.com"],
      }).success
    ).toBe(false);
  });
});
