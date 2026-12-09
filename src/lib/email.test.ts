import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// observe.ts pulls in @sentry/nextjs; stub it so the suite stays light and no
// error is actually reported to Sentry when we assert a failure path.
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { emailDeliveryReadiness, sendEmail } from "./email";

/** The last body posted to Resend, parsed back to an object. */
function lastPostedBody(fetchMock: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const [, init] = fetchMock.mock.calls.at(-1)!;
  return JSON.parse((init as RequestInit).body as string);
}

describe("sendEmail", () => {
  const OLD_ENV = { ...process.env };

  beforeEach(() => {
    process.env.RESEND_API_KEY = "re_test_key";
    delete process.env.RESEND_FROM;
    delete process.env.RESEND_DISABLED_ORG_IDS;
  });

  afterEach(() => {
    process.env = { ...OLD_ENV };
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** A Resend-style 200 whose JSON body carries the outbound message id. */
  function okResponse(id = "msg_test_123"): Response {
    return new Response(JSON.stringify({ id }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  it("blocks the selected company before transport, including attachments", async () => {
    process.env.RESEND_DISABLED_ORG_IDS = " org_default , ";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(emailDeliveryReadiness("org_default")).toMatchObject({ ready: false, code: "EMAIL_DISABLED_FOR_ORG" });
    await expect(sendEmail("recipient@example.com", "Subject", "Body", {
      orgId: "org_default", html: "<p>Body</p>", attachments: [{ filename: "report.csv", content: Buffer.from("a,b") }],
    })).resolves.toEqual({ ok: false, messageId: null, attempted: false, ambiguous: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("preserves delivery for other companies and uses exact IDs", async () => {
    process.env.RESEND_DISABLED_ORG_IDS = "org_default";
    const fetchMock = vi.fn(async () => okResponse());
    vi.stubGlobal("fetch", fetchMock);
    await expect(sendEmail("recipient@example.com", "Subject", "Body", { orgId: "org_default_other" }))
      .resolves.toMatchObject({ ok: true, attempted: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(lastPostedBody(fetchMock).orgId).toBeUndefined();
  });

  it("refuses unscoped sends while a company suppression list is configured", async () => {
    process.env.RESEND_DISABLED_ORG_IDS = "org_default";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(emailDeliveryReadiness()).toMatchObject({ ready: false, code: "EMAIL_ORG_REQUIRED" });
    await expect(sendEmail("recipient@example.com", "Subject", "Body"))
      .resolves.toMatchObject({ ok: false, attempted: false, ambiguous: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns { ok:false, messageId:null } and does not call fetch when RESEND_API_KEY is unset", async () => {
    delete process.env.RESEND_API_KEY;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const res = await sendEmail("to@x.com", "Subject", "Body");

    expect(res).toEqual({ ok: false, messageId: null, attempted: false, ambiguous: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails closed in production when no verified sender is configured", async () => {
    process.env.VERCEL_ENV = "production";
    delete process.env.RESEND_FROM;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    expect(emailDeliveryReadiness()).toMatchObject({
      ready: false,
      code: "EMAIL_SENDER_NOT_CONFIGURED",
    });
    await expect(sendEmail("driver@example.com", "Statement", "Body")).resolves.toEqual({
      ok: false,
      messageId: null,
      attempted: false,
      ambiguous: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("permits production delivery when both the API key and sender are configured", () => {
    process.env.VERCEL_ENV = "production";
    process.env.RESEND_FROM = "JKX Logistics <settlements@example.com>";
    expect(emailDeliveryReadiness()).toEqual({ ready: true });
  });

  it("preserves plain text, adds the branded HTML alternative and returns the provider messageId", async () => {
    const fetchMock = vi.fn(async () => okResponse("msg_abc"));
    vi.stubGlobal("fetch", fetchMock);

    const res = await sendEmail("to@x.com", "Hello", "Plain body");

    expect(res).toEqual({ ok: true, messageId: "msg_abc", attempted: true, ambiguous: false });
    const body = lastPostedBody(fetchMock);
    expect(body.from).toBe("Billing Clerk <onboarding@resend.dev>");
    expect(body.to).toBe("to@x.com");
    expect(body.subject).toBe("Hello");
    expect(body.text).toBe("Plain body");
    expect(body.html).toContain("Plain body");
    expect(body.html).toContain("Haulspan Command");
    expect(body.attachments).toBeUndefined();
    expect(body.reply_to).toBeUndefined();
  });

  it("ok stays true with messageId null when the success body has no parseable id", async () => {
    // A 200 with an empty (non-JSON) body must NOT flip a successful send to a failure.
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await sendEmail("to@x.com", "Hello", "Body");

    expect(res).toEqual({ ok: true, messageId: null, attempted: true, ambiguous: false });
  });

  it("passes reply_to through to the Resend payload when replyTo is set", async () => {
    const fetchMock = vi.fn(async () => okResponse());
    vi.stubGlobal("fetch", fetchMock);

    await sendEmail("to@x.com", "Hello", "Body", { replyTo: "replies@ar.example" });

    expect(lastPostedBody(fetchMock).reply_to).toBe("replies@ar.example");
  });

  it("RESEND_FROM overrides the from address", async () => {
    process.env.RESEND_FROM = "Acme Billing <billing@acme.example>";
    const fetchMock = vi.fn(async () => okResponse());
    vi.stubGlobal("fetch", fetchMock);

    await sendEmail("to@x.com", "Hello", "Body");

    expect(lastPostedBody(fetchMock).from).toBe("Acme Billing <billing@acme.example>");
  });

  it("base64-encodes attachment content and passes the filename through", async () => {
    const fetchMock = vi.fn(async () => okResponse());
    vi.stubGlobal("fetch", fetchMock);

    const pdf = Buffer.from("%PDF-1.7 fake bytes");
    const res = await sendEmail("to@x.com", "Invoice", "See attached.", {
      html: "<p>See attached.</p>",
      attachments: [{ filename: "invoice.pdf", content: pdf }],
    });

    expect(res.ok).toBe(true);
    const body = lastPostedBody(fetchMock);
    expect(body.html).toBe("<p>See attached.</p>");
    const attachments = body.attachments as Array<{ filename: string; content: string }>;
    expect(attachments).toHaveLength(1);
    expect(attachments[0].filename).toBe("invoice.pdf");
    // content is base64 of the raw buffer, and round-trips back to the bytes.
    expect(attachments[0].content).toBe(pdf.toString("base64"));
    expect(Buffer.from(attachments[0].content, "base64").toString()).toBe("%PDF-1.7 fake bytes");
  });

  it("returns { ok:false, messageId:null } (never throws) on a non-ok Resend response", async () => {
    const fetchMock = vi.fn(async () => new Response("bad", { status: 422 }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await sendEmail("to@x.com", "Hello", "Body");

    expect(res).toEqual({ ok: false, messageId: null, attempted: true, ambiguous: false });
  });

  it("treats a provider 5xx as ambiguous because acceptance cannot be disproved", async () => {
    const fetchMock = vi.fn(async () => new Response("provider failed", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await sendEmail("to@x.com", "Hello", "Body");

    expect(res).toEqual({ ok: false, messageId: null, attempted: true, ambiguous: true });
  });

  it("returns { ok:false, messageId:null } (never throws) when fetch itself rejects", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("network down");
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await sendEmail("to@x.com", "Hello", "Body");

    expect(res).toEqual({ ok: false, messageId: null, attempted: true, ambiguous: true });
  });
});
