import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { NextResponse } from "next/server";

/**
 * require-tma unit tests. The initData VALIDATION itself is covered exhaustively
 * in init-data.test.ts; here we mock parseAndValidateInitData to a controllable
 * result and drive the GATE logic: header presence, TelegramUser resolution,
 * driver-orphan handling, owner all-access, no-row fail-closed, and the uniform
 * 401 (no reason leak) for every validation failure. prisma + rate-limit are
 * mocked (invoice.test.ts mock-withOrg style).
 */
const findUnique = vi.fn();
const checkRateLimit = vi.fn();
const parseAndValidateInitData = vi.fn();
const captureError = vi.fn();

vi.mock("@/lib/db", () => ({
  default: { telegramUser: { findUnique: (...a: unknown[]) => findUnique(...a) } },
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => checkRateLimit(...a),
  rateLimitedResponse: () => NextResponse.json({ error: "Too many requests" }, { status: 429 }),
}));
vi.mock("@/lib/telegram/init-data", () => ({
  parseAndValidateInitData: (...a: unknown[]) => parseAndValidateInitData(...a),
  INIT_DATA_MAX_AGE_SECONDS: 3600,
}));
vi.mock("@/lib/observe", () => ({ captureError: (...a: unknown[]) => captureError(...a) }));

import { requireTma } from "./require-tma";

/** Build a NextRequest-ish object with a headers.get() the gate reads. */
function req(header: string | null): { headers: { get: (k: string) => string | null } } {
  return { headers: { get: (k: string) => (k === "x-telegram-init-data" ? header : null) } };
}

const OLD_TOKEN = process.env.TELEGRAM_DRIVER_BOT_TOKEN;
beforeEach(() => {
  vi.clearAllMocks();
  process.env.TELEGRAM_DRIVER_BOT_TOKEN = "test-bot-token";
  checkRateLimit.mockResolvedValue({ ok: true });
  parseAndValidateInitData.mockReturnValue({
    ok: true,
    telegramId: "42",
    user: { id: "42" },
    authDate: new Date(),
  });
});

async function status(res: TmaResult): Promise<number> {
  return res instanceof NextResponse ? res.status : 200;
}
type TmaResult = Awaited<ReturnType<typeof requireTma>>;

describe("requireTma", () => {
  it("resolves a linked DRIVER to its org + driverId", async () => {
    findUnique.mockResolvedValue({ orgId: "org_1", role: "driver", driverId: "drv_1" });
    const res = await requireTma(req("raw-init-data") as never);
    expect(res).not.toBeInstanceOf(NextResponse);
    if (!(res instanceof NextResponse)) {
      expect(res).toEqual({ orgId: "org_1", role: "driver", driverId: "drv_1", telegramId: "42" });
    }
  });

  it("resolves an OWNER with driverId null (all-access within org)", async () => {
    findUnique.mockResolvedValue({ orgId: "org_1", role: "owner", driverId: null });
    const res = await requireTma(req("raw") as never);
    expect(res).not.toBeInstanceOf(NextResponse);
    if (!(res instanceof NextResponse)) {
      expect(res.role).toBe("owner");
      expect(res.driverId).toBeNull();
      expect(res.orgId).toBe("org_1");
    }
  });

  it("401s a driver-role row whose driverId is an orphaned NULL (SetNull)", async () => {
    findUnique.mockResolvedValue({ orgId: "org_1", role: "driver", driverId: null });
    const res = await requireTma(req("raw") as never);
    expect(await status(res)).toBe(401);
  });

  it("401s when there is NO TelegramUser row (fail closed, no LEGACY_ORG_ID)", async () => {
    findUnique.mockResolvedValue(null);
    const res = await requireTma(req("raw") as never);
    expect(await status(res)).toBe(401);
  });

  it("401s (uniform) when initData is expired — no reason leak", async () => {
    parseAndValidateInitData.mockReturnValue({ ok: false, reason: "expired" });
    const res = await requireTma(req("raw") as never);
    expect(await status(res)).toBe(401);
    if (res instanceof NextResponse) {
      const body = await res.json();
      expect(body).toEqual({ error: "Unauthorized" });
      expect(JSON.stringify(body)).not.toContain("expired");
    }
    // Never even queried the DB on a validation failure.
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("401s (uniform) when the hash is bad", async () => {
    parseAndValidateInitData.mockReturnValue({ ok: false, reason: "bad_hash" });
    const res = await requireTma(req("raw") as never);
    expect(await status(res)).toBe(401);
    if (res instanceof NextResponse) {
      expect(JSON.stringify(await res.json())).not.toContain("bad_hash");
    }
  });

  it("401s when the header is missing entirely", async () => {
    const res = await requireTma(req(null) as never);
    expect(await status(res)).toBe(401);
    expect(parseAndValidateInitData).not.toHaveBeenCalled();
  });

  it("503s 'Driver app not configured' when the DRIVER bot token is unset (no owner-token fallback)", async () => {
    delete process.env.TELEGRAM_DRIVER_BOT_TOKEN;
    // Even if the owner token is set, there is deliberately NO fallback.
    process.env.TELEGRAM_BOT_TOKEN = "owner-token-must-not-be-used";
    const res = await requireTma(req("raw") as never);
    expect(await status(res)).toBe(503);
    if (res instanceof NextResponse) {
      expect((await res.json()).error).toBe("Driver app not configured");
    }
    // Never even attempted to validate initData against the owner token.
    expect(parseAndValidateInitData).not.toHaveBeenCalled();
    process.env.TELEGRAM_DRIVER_BOT_TOKEN = "test-bot-token";
    delete process.env.TELEGRAM_BOT_TOKEN;
  });

  it("applies the tma rate limit AFTER auth, keyed on telegramId", async () => {
    findUnique.mockResolvedValue({ orgId: "org_1", role: "driver", driverId: "drv_1" });
    await requireTma(req("raw") as never);
    expect(checkRateLimit).toHaveBeenCalledWith("tma", "42");
  });

  it("returns the 429 when the rate limit trips (after successful auth)", async () => {
    findUnique.mockResolvedValue({ orgId: "org_1", role: "driver", driverId: "drv_1" });
    checkRateLimit.mockResolvedValue({ ok: false, retryAfterSeconds: 30 });
    const res = await requireTma(req("raw") as never);
    expect(await status(res)).toBe(429);
  });

  it("401s (and captures) on an unexpected DB throw — never leaks the initData", async () => {
    findUnique.mockRejectedValue(new Error("db down"));
    const res = await requireTma(req("raw-secret-init-data") as never);
    expect(await status(res)).toBe(401);
    expect(captureError).toHaveBeenCalled();
    // The captured context must not carry the raw initData string.
    const ctxArg = captureError.mock.calls[0]?.[1];
    expect(JSON.stringify(ctxArg)).not.toContain("raw-secret-init-data");
  });

  afterAll(() => {
    // Restore the original token after the suite so we don't leak test env.
    if (OLD_TOKEN === undefined) delete process.env.TELEGRAM_DRIVER_BOT_TOKEN;
    else process.env.TELEGRAM_DRIVER_BOT_TOKEN = OLD_TOKEN;
  });
});
