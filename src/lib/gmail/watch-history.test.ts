import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  gmailFetch: vi.fn(),
}));

vi.mock("@/lib/gmail/client", () => ({
  gmailFetch: mocks.gmailFetch,
  requestConnectingGmailWatch: vi.fn(),
  GmailConnectionError: class GmailConnectionError extends Error {
    constructor(
      message: string,
      public readonly code: string
    ) {
      super(message);
      this.name = "GmailConnectionError";
    }
  },
}));
vi.mock("@/lib/with-org", () => ({ withOrg: vi.fn() }));

import { readCurrentGmailHistoryId } from "@/lib/gmail/watch";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("readCurrentGmailHistoryId", () => {
  it("reads and canonicalizes the Gmail profile high-water mark", async () => {
    mocks.gmailFetch.mockResolvedValue({ historyId: "9876543210" });

    await expect(
      readCurrentGmailHistoryId("org-a", "conn-a")
    ).resolves.toBe("9876543210");
    expect(mocks.gmailFetch).toHaveBeenCalledWith(
      "org-a",
      "conn-a",
      "/profile"
    );
  });

  it.each([
    {},
    { historyId: 123 },
    { historyId: "0" },
    { historyId: "001" },
    { historyId: "12x" },
  ])("rejects a malformed profile cursor %#", async (profile) => {
    mocks.gmailFetch.mockResolvedValue(profile);

    await expect(
      readCurrentGmailHistoryId("org-a", "conn-a")
    ).rejects.toMatchObject({
      name: "GmailConnectionError",
      code: "google_error",
    });
  });
});
