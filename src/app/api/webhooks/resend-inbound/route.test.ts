import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * resend-inbound route — the status mapping (the route is thin; the logic lives
 * in inbound.ts and is tested there). Pins:
 *  - unset RESEND_INBOUND_SECRET → 503 (fail closed, never processes)
 *  - failed signature verify → 401 (never calls the handler)
 *  - handled outcomes (stored / replay / dropped) → 200
 *  - a THROWN handler fault → 500 so Resend retries (adjudicated divergence from
 *    the telegram route's always-200 — a broker reply is unrecoverable input and
 *    the idempotent+atomic ingest makes redelivery provably safe)
 */

vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

const verifySvixSignature = vi.fn();
const handleInboundReply = vi.fn();
vi.mock("@/lib/ar-agent/inbound", () => ({
  verifySvixSignature: (...a: unknown[]) => verifySvixSignature(...a),
  handleInboundReply: (...a: unknown[]) => handleInboundReply(...a),
}));

import { POST } from "./route";
import { captureError } from "@/lib/observe";

function req(body = '{"type":"email.received"}'): Request {
  return new Request("https://x.test/api/webhooks/resend-inbound", {
    method: "POST",
    body,
    headers: {
      "svix-id": "msg_1",
      "svix-timestamp": "1800000000",
      "svix-signature": "v1,abc",
    },
  });
}

describe("POST /api/webhooks/resend-inbound — status mapping", () => {
  const OLD_ENV = { ...process.env };

  beforeEach(() => {
    process.env.RESEND_INBOUND_SECRET = "whsec_dGVzdA==";
    verifySvixSignature.mockReset().mockReturnValue({ ok: true });
    handleInboundReply.mockReset().mockResolvedValue({ kind: "stored", brokerReplyId: "br1", agentActionId: "aa1", matched: true });
    vi.mocked(captureError).mockClear();
  });

  afterEach(() => {
    process.env = { ...OLD_ENV };
  });

  it("503 when RESEND_INBOUND_SECRET is unset — never verifies or processes", async () => {
    delete process.env.RESEND_INBOUND_SECRET;
    const res = await POST(req() as never);
    expect(res.status).toBe(503);
    expect(verifySvixSignature).not.toHaveBeenCalled();
    expect(handleInboundReply).not.toHaveBeenCalled();
  });

  it("401 on a failed signature — never calls the handler", async () => {
    verifySvixSignature.mockReturnValue({ ok: false, reason: "bad_signature" });
    const res = await POST(req() as never);
    expect(res.status).toBe(401);
    expect(handleInboundReply).not.toHaveBeenCalled();
  });

  it("200 on stored", async () => {
    const res = await POST(req() as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, result: "stored" });
  });

  it("200 on replay (duplicate delivery is a handled no-op, not a retryable fault)", async () => {
    handleInboundReply.mockResolvedValue({ kind: "replay" });
    const res = await POST(req() as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, result: "replay" });
  });

  it("200 on a deliberate drop", async () => {
    handleInboundReply.mockResolvedValue({ kind: "dropped", reason: "unparseable" });
    const res = await POST(req() as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, result: "dropped" });
  });

  it("500 on a thrown handler fault — captured, so Resend retries the delivery", async () => {
    handleInboundReply.mockRejectedValue(new Error("db down"));
    const res = await POST(req() as never);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, result: "error" });
    expect(vi.mocked(captureError)).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ scope: "webhooks.resend-inbound" })
    );
  });
});
