import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the prisma client so resolveOrg's TelegramUser lookup is controllable and
// the import is side-effect-free (no pg Pool). The mock returns whatever
// findUnique is set to per-test.
const findUnique = vi.fn();
vi.mock("@/lib/db", () => ({
  default: { telegramUser: { findUnique: (...a: unknown[]) => findUnique(...a) } },
}));

import { resolveOrg, LEGACY_ORG_ID } from "./org-context";

describe("resolveOrg — Telegram → tenant resolution (P5)", () => {
  beforeEach(() => findUnique.mockReset());

  it("returns the mapped orgId when a TelegramUser row exists", async () => {
    findUnique.mockResolvedValue({ orgId: "org_carrier_B" });
    const org = await resolveOrg(123456);
    expect(org).toBe("org_carrier_B");
    // Looks up by stringified telegramId (the column is a String).
    expect(findUnique).toHaveBeenCalledWith({
      where: { telegramId: "123456" },
      select: { orgId: true },
    });
  });

  it("two different senders resolve to two different orgs (no cross-tenant leak)", async () => {
    findUnique.mockResolvedValueOnce({ orgId: "org_A" }).mockResolvedValueOnce({ orgId: "org_B" });
    const a = await resolveOrg(111);
    const b = await resolveOrg(222);
    expect(a).toBe("org_A");
    expect(b).toBe("org_B");
    expect(a).not.toBe(b);
  });

  it("falls back to the legacy default org for an allowed-but-unmapped sender (backward compat)", async () => {
    findUnique.mockResolvedValue(null);
    const org = await resolveOrg(999);
    expect(org).toBe(LEGACY_ORG_ID);
    expect(LEGACY_ORG_ID).toBe("org_default");
  });

  it("returns null when there is no sender id (fail-closed signal for the allowlist)", async () => {
    const org = await resolveOrg(undefined);
    expect(org).toBeNull();
    // Must NOT hit the DB when there's no id to resolve.
    expect(findUnique).not.toHaveBeenCalled();
  });
});
