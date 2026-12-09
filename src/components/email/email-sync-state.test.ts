import { describe, expect, it } from "vitest";
import {
  applyEmailSyncResult,
  buildEmailSyncInput,
  changeEmailSyncRange,
  initialEmailSyncProgress,
} from "@/components/email/email-sync-state";

describe("Email Sync continuation state", () => {
  it("reuses the returned continuation and resets it on range/account change", () => {
    const initial = {
      ...initialEmailSyncProgress("conn-a"),
      from: "2026-07-01",
      to: "2026-07-19",
    };
    const continued = applyEmailSyncResult(initial, "conn-a", {
      connectionId: "conn-a",
      scanned: 500,
      classified: 0,
      review: 0,
      skipped: 500,
      failed: 0,
      hasMore: true,
      continuation: "opaque-page-11",
    });

    expect(buildEmailSyncInput(continued, "conn-a")).toEqual({
      connectionId: "conn-a",
      from: "2026-07-01",
      to: "2026-07-19",
      continuation: "opaque-page-11",
    });
    expect(
      changeEmailSyncRange(
        continued,
        "from",
        "2026-07-02",
        "conn-a"
      ).continuation
    ).toBeNull();
    expect(buildEmailSyncInput(continued, "conn-b").continuation).toBeUndefined();
  });
});
