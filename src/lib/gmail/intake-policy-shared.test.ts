import { describe, expect, it } from "vitest";
import {
  GMAIL_PROMOTIONS_LABEL_ID,
  GMAIL_SOCIAL_LABEL_ID,
  gmailMessageMatchesIntakePolicy,
  normalizeGmailIntakeLabelIds,
} from "@/lib/gmail/intake-policy-shared";

describe("Gmail intake policy", () => {
  it("uses ANY-of semantics for selected Gmail label IDs", () => {
    const labels = ["INBOX", GMAIL_PROMOTIONS_LABEL_ID];
    expect(
      gmailMessageMatchesIntakePolicy(labels, {
        mode: "AllExcept",
        labelIds: [GMAIL_PROMOTIONS_LABEL_ID, GMAIL_SOCIAL_LABEL_ID],
      })
    ).toBe(false);
    expect(
      gmailMessageMatchesIntakePolicy(labels, {
        mode: "OnlySelected",
        labelIds: [GMAIL_SOCIAL_LABEL_ID, GMAIL_PROMOTIONS_LABEL_ID],
      })
    ).toBe(true);
  });

  it("preserves all incoming mail for an empty blacklist", () => {
    expect(
      gmailMessageMatchesIntakePolicy(["INBOX"], {
        mode: "AllExcept",
        labelIds: [],
      })
    ).toBe(true);
  });

  it("treats an empty whitelist as a deliberate automation pause", () => {
    expect(
      gmailMessageMatchesIntakePolicy(["INBOX"], {
        mode: "OnlySelected",
        labelIds: [],
      })
    ).toBe(false);
  });

  it("never admits non-INBOX changes into incoming automation", () => {
    expect(
      gmailMessageMatchesIntakePolicy(["SENT", GMAIL_SOCIAL_LABEL_ID], {
        mode: "OnlySelected",
        labelIds: [GMAIL_SOCIAL_LABEL_ID],
      })
    ).toBe(false);
  });

  it("normalizes duplicates and blank IDs without changing account IDs", () => {
    expect(
      normalizeGmailIntakeLabelIds([
        " CATEGORY_SOCIAL ",
        "",
        "CATEGORY_SOCIAL",
        "Label_42",
      ])
    ).toEqual(["CATEGORY_SOCIAL", "Label_42"]);
  });
});
