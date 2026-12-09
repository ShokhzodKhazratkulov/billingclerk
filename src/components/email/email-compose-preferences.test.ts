import { describe, expect, it } from "vitest";
import {
  gmailReplyCcDecision,
  gmailSendRequiresConfirmation,
  gmailSignatureDefault,
} from "@/components/email/email-compose-preferences";

describe("Gmail compose preferences", () => {
  it("confirms only the configured send modes", () => {
    expect(gmailSendRequiresConfirmation("Never", "Reply")).toBe(false);
    expect(gmailSendRequiresConfirmation("Replies", "New")).toBe(false);
    expect(gmailSendRequiresConfirmation("Replies", "Reply")).toBe(true);
    expect(gmailSendRequiresConfirmation("Replies", "ReplyAll")).toBe(true);
    expect(gmailSendRequiresConfirmation("Replies", "New", true)).toBe(true);
    expect(gmailSendRequiresConfirmation("Always", "Forward")).toBe(true);
  });

  it("uses explicit CC decisions without changing Reply All", () => {
    expect(gmailReplyCcDecision("Never", true)).toBe("reply");
    expect(gmailReplyCcDecision("Ask", true)).toBe("ask");
    expect(gmailReplyCcDecision("Always", true)).toBe("reply-all");
    expect(gmailReplyCcDecision("Always", false)).toBe("reply");
  });

  it("applies separate signature defaults to new mail and replies", () => {
    const connection = {
      signatureEnabled: true,
      signatureOnNew: false,
      signatureOnReply: true,
    };
    expect(gmailSignatureDefault(connection, "New")).toBe(false);
    expect(gmailSignatureDefault(connection, "Forward")).toBe(false);
    expect(gmailSignatureDefault(connection, "Reply")).toBe(true);
  });
});
