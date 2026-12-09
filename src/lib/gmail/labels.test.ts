import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  gmailFetch: vi.fn(),
}));

vi.mock("@/lib/gmail/client", async () => {
  class GmailConnectionError extends Error {
    constructor(
      message: string,
      public readonly code: string
    ) {
      super(message);
      this.name = "GmailConnectionError";
    }
  }
  return { gmailFetch: mocks.gmailFetch, GmailConnectionError };
});

import {
  applyGmailCategoryLabel,
  ensureGmailCategoryLabels,
} from "@/lib/gmail/labels";
import { GmailConnectionError } from "@/lib/gmail/client";
import {
  GMAIL_CATEGORY_LABELS,
  type GmailCategory,
} from "@/lib/gmail/types";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.gmailFetch.mockReset();
});

describe("controlled Gmail labels", () => {
  it("returns existing managed labels without cluttering a new inbox", async () => {
    mocks.gmailFetch.mockResolvedValue({
      labels: [
        { id: "label-billing", name: GMAIL_CATEGORY_LABELS.billing },
        { id: "personal", name: "Personal" },
      ],
    });

    const result = await ensureGmailCategoryLabels("org-a", "conn-a");
    expect(result).toEqual(new Map([["billing", "label-billing"]]));
    const creates = mocks.gmailFetch.mock.calls.filter(
      (call) => call[3]?.method === "POST"
    );
    expect(creates).toHaveLength(0);
  });

  it("creates only the category selected from message content", async () => {
    mocks.gmailFetch
      .mockResolvedValueOnce({
        id: "label-dispatch",
        name: GMAIL_CATEGORY_LABELS.dispatch,
      })
      .mockResolvedValueOnce({});

    const labels = new Map<GmailCategory, string>();
    await applyGmailCategoryLabel({
      orgId: "org-a",
      connectionId: "conn-a",
      messageId: "message-a",
      category: "dispatch",
      labels,
    });

    expect(labels).toEqual(new Map([["dispatch", "label-dispatch"]]));
    expect(mocks.gmailFetch).toHaveBeenNthCalledWith(
      1,
      "org-a",
      "conn-a",
      "/labels",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("adopts the winner when concurrent selected-label creation races", async () => {
    mocks.gmailFetch
      .mockRejectedValueOnce(
        new GmailConnectionError("duplicate label", "google_error")
      )
      .mockResolvedValueOnce({
        labels: [{ id: "label-billing", name: GMAIL_CATEGORY_LABELS.billing }],
      })
      .mockResolvedValueOnce({});

    const labels = new Map<GmailCategory, string>();
    await applyGmailCategoryLabel({
      orgId: "org-a",
      connectionId: "conn-a",
      messageId: "message-a",
      category: "billing",
      labels,
    });
    expect(labels.get("billing")).toBe("label-billing");
  });

  it("does not hide non-Gmail errors or a relist with no winning label", async () => {
    mocks.gmailFetch
      .mockRejectedValueOnce(new Error("network exploded"));
    await expect(
      applyGmailCategoryLabel({
        orgId: "org-a",
        connectionId: "conn-a",
        messageId: "message-a",
        category: "billing",
        labels: new Map(),
      })
    ).rejects.toThrow("network exploded");

    vi.clearAllMocks();
    mocks.gmailFetch
      .mockRejectedValueOnce(
        new GmailConnectionError("duplicate label", "google_error")
      )
      .mockResolvedValueOnce({ labels: [] });
    await expect(
      applyGmailCategoryLabel({
        orgId: "org-a",
        connectionId: "conn-a",
        messageId: "message-a",
        category: "billing",
        labels: new Map(),
      })
    ).rejects.toThrow("duplicate label");
  });

  it("applies one controlled label while removing every other managed label", async () => {
    mocks.gmailFetch.mockResolvedValue({});
    const labels = new Map([
      ["billing", "label-billing"],
      ["dispatch", "label-dispatch"],
      ["ai-review", "label-review"],
    ] as const);

    await expect(
      applyGmailCategoryLabel({
        orgId: "org-a",
        connectionId: "conn-a",
        messageId: "message/with spaces",
        category: "dispatch",
        labels,
      })
    ).resolves.toBe("label-dispatch");
    expect(mocks.gmailFetch).toHaveBeenCalledWith(
      "org-a",
      "conn-a",
      "/messages/message%2Fwith%20spaces/modify",
      {
        method: "POST",
        body: JSON.stringify({
          addLabelIds: ["label-dispatch"],
          removeLabelIds: ["label-billing", "label-review"],
        }),
      }
    );
  });
});
