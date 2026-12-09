import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
}));

vi.mock("@/lib/with-org", () => ({
  withOrg: async (
    orgId: string,
    run: (tx: {
      gmailConnection: { findFirst: typeof mocks.findFirst };
    }) => unknown
  ) => {
    expect(orgId).toBe("org-a");
    return run({ gmailConnection: { findFirst: mocks.findFirst } });
  },
}));

import { hasOfficialGmailTakeover } from "@/lib/gmail/connection-status";

describe("official Gmail connection status", () => {
  it("keeps legacy retired across active, reauth, setup-error, and revoked states", async () => {
    mocks.findFirst.mockResolvedValueOnce({ id: "conn-a" });
    await expect(
      hasOfficialGmailTakeover("org-a")
    ).resolves.toBe(true);
    expect(mocks.findFirst).toHaveBeenCalledWith({
      where: { orgId: "org-a" },
      select: { id: true },
    });

    mocks.findFirst.mockResolvedValueOnce(null);
    await expect(
      hasOfficialGmailTakeover("org-a")
    ).resolves.toBe(false);
  });
});
