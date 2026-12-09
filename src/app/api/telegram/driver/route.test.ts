import { vi, describe, it, expect, beforeEach } from "vitest";

/**
 * Driver-bot webhook route (S1b) — fail-closed secret contract.
 *
 * Mirrors the owner webhook shape but gates on the driver bot's OWN
 * TELEGRAM_DRIVER_WEBHOOK_SECRET (distinct from TELEGRAM_WEBHOOK_SECRET). This
 * test pins the security contract:
 *   - secret UNSET            → 500 (fail closed, refuses every update)
 *   - wrong / missing header  → 401 (timing-safe compare)
 *   - correct header          → 200, update dispatched to the driver bot
 *   - handler throws          → still 200 (Telegram must not retry)
 * ensureDriverBot is mocked so no network/DB is touched.
 */
const handleUpdate = vi.fn(async () => {});
vi.mock("@/lib/telegram/driver-bot", () => ({
  ensureDriverBot: vi.fn(async () => ({ handleUpdate })),
}));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { NextRequest } from "next/server";
import { ensureDriverBot } from "@/lib/telegram/driver-bot";
import { POST } from "./route";

const SECRET = "driver-webhook-secret-value";

function req(headerSecret?: string) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (headerSecret !== undefined) headers["x-telegram-bot-api-secret-token"] = headerSecret;
  return new NextRequest("http://x/api/telegram/driver", {
    method: "POST",
    headers,
    body: JSON.stringify({ update_id: 1, message: { text: "hi" } }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("TELEGRAM_DRIVER_WEBHOOK_SECRET", SECRET);
});

describe("POST /api/telegram/driver — secret gate", () => {
  it("500 (fail closed) when TELEGRAM_DRIVER_WEBHOOK_SECRET is unset — never dispatches", async () => {
    vi.stubEnv("TELEGRAM_DRIVER_WEBHOOK_SECRET", "");
    const res = await POST(req(SECRET));
    expect(res.status).toBe(500);
    expect(ensureDriverBot).not.toHaveBeenCalled();
    expect(handleUpdate).not.toHaveBeenCalled();
  });

  it("401 when the secret-token header is missing", async () => {
    const res = await POST(req(undefined));
    expect(res.status).toBe(401);
    expect(handleUpdate).not.toHaveBeenCalled();
  });

  it("401 when the secret-token header is wrong", async () => {
    const res = await POST(req("not-the-secret"));
    expect(res.status).toBe(401);
    expect(handleUpdate).not.toHaveBeenCalled();
  });

  it("does NOT accept the owner bot's TELEGRAM_WEBHOOK_SECRET (two independent secrets)", async () => {
    vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "owner-secret");
    const res = await POST(req("owner-secret"));
    expect(res.status).toBe(401);
    expect(handleUpdate).not.toHaveBeenCalled();
  });

  it("200 and dispatches the update when the header matches", async () => {
    const res = await POST(req(SECRET));
    expect(res.status).toBe(200);
    expect(ensureDriverBot).toHaveBeenCalledOnce();
    expect(handleUpdate).toHaveBeenCalledOnce();
  });

  it("still returns 200 when the bot handler throws (Telegram must not retry)", async () => {
    handleUpdate.mockRejectedValueOnce(new Error("boom"));
    const res = await POST(req(SECRET));
    expect(res.status).toBe(200);
  });
});
