import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock prisma (RLS-exempt token/telegramUser lookups) and withOrg (driver read).
// Each test drives the mocks to reproduce a claim path.
const findUnique = vi.fn(); // DriverInviteToken.findUnique
const tuFindUnique = vi.fn(); // TelegramUser.findUnique (owner-collision check)
const updateMany = vi.fn(); // DriverInviteToken.updateMany (single-use claim)
const upsert = vi.fn(); // TelegramUser.upsert
const orgFindUnique = vi.fn(); // Organization.findUnique
const withOrg = vi.fn(); // driver read
const logAction = vi.fn();
const captureError = vi.fn();

vi.mock("@/lib/db", () => ({
  default: {
    driverInviteToken: {
      findUnique: (...a: unknown[]) => findUnique(...a),
      updateMany: (...a: unknown[]) => updateMany(...a),
    },
    telegramUser: {
      findUnique: (...a: unknown[]) => tuFindUnique(...a),
      upsert: (...a: unknown[]) => upsert(...a),
    },
    organization: { findUnique: (...a: unknown[]) => orgFindUnique(...a) },
  },
}));
vi.mock("@/lib/with-org", () => ({ withOrg: (...a: unknown[]) => withOrg(...a) }));
vi.mock("@/lib/audit", () => ({
  logAction: (...a: unknown[]) => logAction(...a),
  systemActor: (orgId: string, label: string, telegramId: number) => ({
    orgId,
    userId: `system:${label}:${telegramId}`,
    email: `${label}@system.local`,
    role: "system",
  }),
}));
vi.mock("@/lib/observe", () => ({ captureError: (...a: unknown[]) => captureError(...a) }));

import { onboardDriver } from "./driver-onboarding";

/** A minimal grammY-ctx double: records replies + menu-button calls. */
function makeCtx(fromId: number | undefined) {
  const replies: string[] = [];
  const menuButtons: unknown[] = [];
  const ctx = {
    from: fromId === undefined ? undefined : { id: fromId },
    reply: vi.fn(async (t: string) => {
      replies.push(t);
    }),
    api: {
      setChatMenuButton: vi.fn(async (a: unknown) => {
        menuButtons.push(a);
        return true;
      }),
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { ctx: ctx as any, replies, menuButtons };
}

const FUTURE = new Date(Date.now() + 7 * 86_400_000);
const PAST = new Date(Date.now() - 1000);

beforeEach(() => {
  findUnique.mockReset();
  tuFindUnique.mockReset();
  updateMany.mockReset();
  upsert.mockReset();
  orgFindUnique.mockReset();
  withOrg.mockReset();
  logAction.mockReset();
  captureError.mockReset();
  // Sensible defaults for the happy path; individual tests override.
  tuFindUnique.mockResolvedValue(null);
  updateMany.mockResolvedValue({ count: 1 });
  upsert.mockResolvedValue({});
  orgFindUnique.mockResolvedValue({ name: "Acme Carrier" });
  withOrg.mockImplementation(async (_org: string, fn: (tx: unknown) => unknown) =>
    fn({ driver: { findFirst: async () => ({ name: "Jane Driver" }) } })
  );
});

describe("onboardDriver — /start drv_<token> claim", () => {
  it("valid unexpired unaccepted invite → single-use claim, upserts driver TelegramUser, welcomes", async () => {
    findUnique.mockResolvedValue({
      id: "inv1",
      orgId: "orgA",
      driverId: "drvA",
      expiresAt: FUTURE,
      acceptedAt: null,
    });
    const { ctx, replies, menuButtons } = makeCtx(555);

    await onboardDriver(ctx, "tokenABC");

    // Claimed single-use with the acceptedAt:null guard.
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "inv1", acceptedAt: null },
      data: { acceptedAt: expect.any(Date) },
    });
    // Bound the account role:"driver" with driverId (never downgrades — see owner test).
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { telegramId: "555" },
        create: expect.objectContaining({ telegramId: "555", orgId: "orgA", role: "driver", driverId: "drvA" }),
        update: expect.objectContaining({ orgId: "orgA", role: "driver", driverId: "drvA" }),
      })
    );
    // Menu button set to the TMA web app (best-effort, succeeded here).
    expect(menuButtons).toHaveLength(1);
    expect(replies.join("\n")).toMatch(/Welcome/i);
    expect(replies.join("\n")).toMatch(/Jane Driver/);
    expect(logAction).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "system:telegram-driver:555" }),
      {
        action: "telegram.driver.onboard",
        entityType: "Driver",
        entityId: "drvA",
        changes: {
          after: {
            linked: true,
            role: "driver",
            refreshedExistingLink: false,
          },
        },
        route: "telegram driver /start",
      },
      expect.any(Object)
    );
  });

  it("unknown token → polite invalid reply, no claim", async () => {
    findUnique.mockResolvedValue(null);
    const { ctx, replies } = makeCtx(555);
    await onboardDriver(ctx, "nope");
    expect(updateMany).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
    expect(replies.join("\n")).toMatch(/isn't valid/i);
  });

  it("expired invite → expired reply, no claim", async () => {
    findUnique.mockResolvedValue({ id: "inv1", orgId: "orgA", driverId: "drvA", expiresAt: PAST, acceptedAt: null });
    const { ctx, replies } = makeCtx(555);
    await onboardDriver(ctx, "tok");
    expect(updateMany).not.toHaveBeenCalled();
    expect(replies.join("\n")).toMatch(/expired/i);
  });

  it("already-accepted invite → used reply, no claim", async () => {
    findUnique.mockResolvedValue({ id: "inv1", orgId: "orgA", driverId: "drvA", expiresAt: FUTURE, acceptedAt: new Date() });
    const { ctx, replies } = makeCtx(555);
    await onboardDriver(ctx, "tok");
    expect(updateMany).not.toHaveBeenCalled();
    expect(replies.join("\n")).toMatch(/already been used/i);
  });

  it("claim race (updateMany count 0) → already-used reply, does NOT upsert", async () => {
    findUnique.mockResolvedValue({ id: "inv1", orgId: "orgA", driverId: "drvA", expiresAt: FUTURE, acceptedAt: null });
    updateMany.mockResolvedValue({ count: 0 }); // another tap won the race
    const { ctx, replies } = makeCtx(555);
    await onboardDriver(ctx, "tok");
    expect(updateMany).toHaveBeenCalledOnce();
    expect(upsert).not.toHaveBeenCalled();
    expect(replies.join("\n")).toMatch(/already been used/i);
  });

  it("owner-account collision → refuses to downgrade, no claim, no upsert", async () => {
    findUnique.mockResolvedValue({ id: "inv1", orgId: "orgA", driverId: "drvA", expiresAt: FUTURE, acceptedAt: null });
    tuFindUnique.mockResolvedValue({ role: "owner", orgId: "orgA", driverId: null }); // this Telegram id is an owner
    const { ctx, replies } = makeCtx(555);
    await onboardDriver(ctx, "tok");
    expect(updateMany).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
    expect(replies.join("\n")).toMatch(/owner account/i);
  });

  it("cross-ORG driver collision → refuses, does NOT claim the token, no upsert", async () => {
    // Invite is for orgA/drvA, but this Telegram account is already a driver in orgB.
    // Claiming would migrate the account to orgA and orphan orgB — must abort BEFORE claim.
    findUnique.mockResolvedValue({ id: "inv1", orgId: "orgA", driverId: "drvA", expiresAt: FUTURE, acceptedAt: null });
    tuFindUnique.mockResolvedValue({ role: "driver", orgId: "orgB", driverId: "drvB" });
    const { ctx, replies } = makeCtx(555);
    await onboardDriver(ctx, "tok");
    expect(updateMany).not.toHaveBeenCalled(); // token NOT burned
    expect(upsert).not.toHaveBeenCalled();
    expect(replies.join("\n")).toMatch(/already linked to a driver profile/i);
  });

  it("cross-DRIVER same-org collision → refuses, does NOT claim the token, no upsert", async () => {
    // Same org, but the account is already bound to a DIFFERENT driver in that org.
    findUnique.mockResolvedValue({ id: "inv1", orgId: "orgA", driverId: "drvA", expiresAt: FUTURE, acceptedAt: null });
    tuFindUnique.mockResolvedValue({ role: "driver", orgId: "orgA", driverId: "drvB" });
    const { ctx, replies } = makeCtx(555);
    await onboardDriver(ctx, "tok");
    expect(updateMany).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
    expect(replies.join("\n")).toMatch(/already linked to a driver profile/i);
  });

  it("same-org same-driver re-onboard → allowed, claims + upserts (label refresh)", async () => {
    // A fresh invite to the SAME person (same org + same driverId) must still succeed.
    findUnique.mockResolvedValue({ id: "inv1", orgId: "orgA", driverId: "drvA", expiresAt: FUTURE, acceptedAt: null });
    tuFindUnique.mockResolvedValue({ role: "driver", orgId: "orgA", driverId: "drvA" });
    const { ctx, replies } = makeCtx(555);
    await onboardDriver(ctx, "tok");
    expect(updateMany).toHaveBeenCalledOnce();
    expect(upsert).toHaveBeenCalledOnce();
    expect(replies.join("\n")).toMatch(/Welcome/i);
  });

  it("no sender id → no-op (nothing bound, no reply)", async () => {
    const { ctx, replies } = makeCtx(undefined);
    await onboardDriver(ctx, "tok");
    expect(findUnique).not.toHaveBeenCalled();
    expect(replies).toEqual([]);
  });

  it("menu-button API failure is swallowed (onboarding still welcomes)", async () => {
    findUnique.mockResolvedValue({ id: "inv1", orgId: "orgA", driverId: "drvA", expiresAt: FUTURE, acceptedAt: null });
    const { ctx, replies } = makeCtx(555);
    ctx.api.setChatMenuButton.mockRejectedValue(new Error("Bad Request: method not available"));
    await onboardDriver(ctx, "tok");
    expect(upsert).toHaveBeenCalledOnce();
    expect(replies.join("\n")).toMatch(/Welcome/i);
  });
});
