import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GmailMailboxHealthNotice } from "./gmail-mailbox-health-notice";
import {
  GMAIL_CLASSIFICATION_PARTIAL_ERROR_CODE,
  GMAIL_HISTORY_GAP_REVIEW_ERROR_CODE,
} from "@/lib/gmail/types";

describe("GmailMailboxHealthNotice", () => {
  it("explains the unreconstructable part of an expired Gmail history gap", () => {
    const html = renderToStaticMarkup(
      createElement(GmailMailboxHealthNotice, {
        errorCode: GMAIL_HISTORY_GAP_REVIEW_ERROR_CODE,
      })
    );
    expect(html).toContain("history window expired");
    expect(html).toContain("deleted or moved out");
    expect(html).toContain("resumed live processing");
  });

  it("stays hidden for healthy and classification-owned states", () => {
    expect(
      renderToStaticMarkup(
        createElement(GmailMailboxHealthNotice, { errorCode: null })
      )
    ).toBe("");
    expect(
      renderToStaticMarkup(
        createElement(GmailMailboxHealthNotice, {
          errorCode: GMAIL_CLASSIFICATION_PARTIAL_ERROR_CODE,
        })
      )
    ).toBe("");
  });
});
