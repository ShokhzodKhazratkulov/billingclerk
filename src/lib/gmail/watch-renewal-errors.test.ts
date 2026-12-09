import { describe, expect, it } from "vitest";
import { GmailPushRetryableError } from "@/lib/gmail/push";
import { GmailReconBridgeRetryableError } from "@/lib/gmail/recon-bridge";
import { classifyGmailCatchUpError } from "@/lib/gmail/watch-renewal-errors";

describe("classifyGmailCatchUpError", () => {
  it.each(["processing_pending", "delivery_limit"] as const)(
    "treats bounded Recon continuation %s as deferred",
    (code) => {
      expect(
        classifyGmailCatchUpError(
          new GmailReconBridgeRetryableError("bounded Recon work", code)
        )
      ).toEqual({ deferred: true, code });
    }
  );

  it.each(["thread_mismatch", "claim_lost", "processing_failed"] as const)(
    "keeps Recon consistency failure %s hard",
    (code) => {
      expect(
        classifyGmailCatchUpError(
          new GmailReconBridgeRetryableError("consistency failure", code)
        )
      ).toEqual({ deferred: false, code });
    }
  );

  it("preserves the existing bounded push continuation policy", () => {
    expect(
      classifyGmailCatchUpError(
        new GmailPushRetryableError("bounded", "classification_limit")
      )
    ).toEqual({ deferred: true, code: "classification_limit" });
  });
});
