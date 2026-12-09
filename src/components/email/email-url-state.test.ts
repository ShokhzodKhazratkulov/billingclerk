import { describe, expect, it } from "vitest";
import {
  emailUrlHref,
  parseEmailUrl,
  type EmailUrlSnapshot,
} from "@/components/email/email-url-state";

const snapshot: EmailUrlSnapshot = {
  accountId: "connection-a",
  labelId: "BillingClerk/Billing",
  search: {
    text: "rate confirmation",
    exactMatch: true,
    from: "2026-07-01",
    to: "2026-07-19",
  },
  pageTokens: [null, "page-two", "page-three"],
  threadId: "thread-a",
  splitView: false,
};

describe("email URL state", () => {
  it("round-trips the complete pagination stack for shared later-page URLs", () => {
    const href = emailUrlHref(
      new URL("https://example.test/emails?unrelated=kept"),
      snapshot
    );
    const parsed = parseEmailUrl(new URL(href, "https://example.test"));

    expect(href).toContain("unrelated=kept");
    expect(parsed).toEqual({
      accountId: snapshot.accountId,
      labelId: snapshot.labelId,
      search: snapshot.search,
      pageTokens: snapshot.pageTokens,
      threadId: snapshot.threadId,
      splitView: snapshot.splitView,
    });
  });

  it("accepts the legacy single page token without mislabeling the first page", () => {
    expect(
      parseEmailUrl(
        new URL(
          "https://example.test/emails?account=connection-a&page_token=page-two"
        )
      ).pageTokens
    ).toEqual([null, "page-two"]);
  });

  it("caps shared pagination history to a practical URL budget", () => {
    const href = emailUrlHref(new URL("https://example.test/emails"), {
      ...snapshot,
      pageTokens: [
        null,
        ...Array.from({ length: 20 }, (_, index) => `page-${index + 2}`),
      ],
    });

    const encodedTokens = new URL(
      href,
      "https://example.test"
    ).searchParams.getAll("page_token");
    const parsedTokens = parseEmailUrl(
      new URL(href, "https://example.test")
    ).pageTokens;

    expect(encodedTokens).toHaveLength(8);
    expect(encodedTokens).not.toContain("page-2");
    expect(encodedTokens.at(-1)).toBe("page-21");
    expect(parsedTokens).toHaveLength(9);
    expect(parsedTokens.at(-1)).toBe("page-21");
  });

  it("drops invalid dates, oversized identifiers, and orphaned thread IDs", () => {
    const parsed = parseEmailUrl(
      new URL(
        `https://example.test/emails?account=${"a".repeat(
          500
        )}&thread_id=thread-a&from=tomorrow&to=2026-07-19`
      )
    );

    expect(parsed.accountId).toBeNull();
    expect(parsed.threadId).toBeNull();
    expect(parsed.search.from).toBeUndefined();
    expect(parsed.search.to).toBe("2026-07-19");
  });
});
