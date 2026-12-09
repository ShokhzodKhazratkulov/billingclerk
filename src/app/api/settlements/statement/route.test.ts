import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const session = { orgId: "org1", role: "admin", email: "admin@example.com", userId: "u1" };
const requireOrgSession = vi.fn(async () => session);
const requireRole = vi.fn(async (roles: string[]) => {
  void roles;
  return session;
});
const readStatementForSettlement = vi.fn();
const renderStatementPdf = vi.fn();
const sendStatementEmailWithOutcome = vi.fn();
const claimStatementResend = vi.fn();
const recordStatementDeliveryFailure = vi.fn();
const recordStatementDeliverySuccess = vi.fn();
const findDriverTelegramId = vi.fn();
const sendStatementTelegram = vi.fn();
const captureError = vi.fn();
const emailDeliveryReadiness = vi.fn();

vi.mock("@/lib/require-auth", () => ({
  requireOrgSession: () => requireOrgSession(),
}));
vi.mock("@/lib/require-role", () => ({
  requireRole: (roles: string[]) => requireRole(roles),
}));
vi.mock("@/lib/statement-read", () => ({
  readStatementForSettlement: (...args: unknown[]) => readStatementForSettlement(...args),
  isStatementDeliverable: (status: string) => status === "Finalized" || status === "Paid",
}));
vi.mock("@/lib/pdf/statement-pdf", () => ({
  renderStatementPdf: (...args: unknown[]) => renderStatementPdf(...args),
}));
vi.mock("@/lib/statement-email", () => ({
  sendStatementEmailWithOutcome: (...args: unknown[]) => sendStatementEmailWithOutcome(...args),
}));
vi.mock("@/lib/statement-resend", () => ({
  claimStatementResend: (...args: unknown[]) => claimStatementResend(...args),
  recordStatementDeliveryFailure: (...args: unknown[]) =>
    recordStatementDeliveryFailure(...args),
  recordStatementDeliverySuccess: (...args: unknown[]) => recordStatementDeliverySuccess(...args),
}));
vi.mock("@/lib/statement-telegram", () => ({
  findDriverTelegramId: (...args: unknown[]) => findDriverTelegramId(...args),
  sendStatementTelegram: (...args: unknown[]) => sendStatementTelegram(...args),
}));
vi.mock("@/lib/observe", () => ({ captureError: (...args: unknown[]) => captureError(...args) }));
vi.mock("@/lib/email", () => ({
  emailDeliveryReadiness: (orgId: string) => emailDeliveryReadiness(orgId),
}));

import { GET, POST } from "./route";

const vm = { meta: { statementNumber: 17 }, header: {}, moneySummary: {}, trips: [], deductions: [], recurring: [] };
const okRead = (settlementStatus = "Finalized") => ({
  status: "ok",
  vm,
  driverEmail: "driver@example.com",
  driverId: "driver1",
  settlementStatus,
});

function get(query = "id=stmt1") {
  return new NextRequest(`http://x/api/settlements/statement?${query}`);
}

function post(body: unknown) {
  return new NextRequest("http://x/api/settlements/statement", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requestId: "123e4567-e89b-42d3-a456-426614174000", ...(body as object) }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireOrgSession.mockResolvedValue(session);
  requireRole.mockResolvedValue(session);
  readStatementForSettlement.mockResolvedValue(okRead());
  renderStatementPdf.mockResolvedValue(Buffer.from("%PDF-test"));
  sendStatementEmailWithOutcome.mockResolvedValue({
    sent: true,
    attempted: true,
    ambiguous: false,
  });
  claimStatementResend.mockResolvedValue(true);
  recordStatementDeliveryFailure.mockResolvedValue(true);
  recordStatementDeliverySuccess.mockResolvedValue(true);
  findDriverTelegramId.mockResolvedValue("123");
  sendStatementTelegram.mockResolvedValue(true);
  emailDeliveryReadiness.mockReturnValue({ ready: true });
});

describe("GET /api/settlements/statement", () => {
  it("role-gates the JSON payroll view to operational settlement roles", async () => {
    const response = await GET(get());
    expect(response.status).toBe(200);
    expect(requireOrgSession).not.toHaveBeenCalled();
    expect(requireRole).toHaveBeenCalledWith(["admin", "dispatcher", "accountant"]);
    await expect(response.json()).resolves.toEqual(vm);
  });

  it("role-gates PDF download and returns the shared renderer bytes", async () => {
    const response = await GET(get("id=stmt1&download=1"));
    expect(response.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "accountant"]);
    expect(renderStatementPdf).toHaveBeenCalledWith(vm);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="statement-17.pdf"'
    );
    expect(Buffer.from(await response.arrayBuffer()).toString()).toBe("%PDF-test");
  });

  it("sanitizes the statement reference before placing it in Content-Disposition", async () => {
    readStatementForSettlement.mockResolvedValue({
      ...okRead(),
      vm: { ...vm, meta: { statementNumber: '17"\r\nX-Evil: yes' } },
    });
    const response = await GET(get("id=stmt1&download=1"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="statement-17---X-Evil--yes.pdf"'
    );
  });

  it.each(["Draft", "Voided"])("rejects downloading a %s statement", async (status) => {
    readStatementForSettlement.mockResolvedValue(okRead(status));
    const response = await GET(get("id=stmt1&download=1"));
    expect(response.status).toBe(409);
    expect(renderStatementPdf).not.toHaveBeenCalled();
  });
});

describe("POST /api/settlements/statement", () => {
  it("resends in manual mode behind the original admin/accountant gate", async () => {
    const response = await POST(post({ id: "stmt1" }));
    expect(response.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin", "accountant"]);
    expect(claimStatementResend).toHaveBeenCalledWith(
      "org1", "stmt1", "123e4567-e89b-42d3-a456-426614174000"
    );
    expect(sendStatementEmailWithOutcome).toHaveBeenCalledWith(
      "org1",
      "stmt1",
      { manual: true }
    );
    expect(recordStatementDeliverySuccess).toHaveBeenCalledWith(
      "org1", "stmt1", "123e4567-e89b-42d3-a456-426614174000", "email", session
    );
    await expect(response.json()).resolves.toEqual({ sent: true, channel: "email" });
  });

  it("claims and sends through Telegram when the driver is linked", async () => {
    const response = await POST(post({ id: "stmt1", channel: "telegram" }));
    expect(response.status).toBe(200);
    expect(findDriverTelegramId).toHaveBeenCalledWith("org1", "driver1");
    expect(claimStatementResend).toHaveBeenCalledWith(
      "org1", "stmt1", "123e4567-e89b-42d3-a456-426614174000"
    );
    expect(sendStatementTelegram).toHaveBeenCalledWith("org1", "stmt1");
    expect(sendStatementEmailWithOutcome).not.toHaveBeenCalled();
    expect(recordStatementDeliverySuccess).toHaveBeenCalledWith(
      "org1", "stmt1", "123e4567-e89b-42d3-a456-426614174000", "telegram", session
    );
  });

  it("falls back to email-only before claiming when Telegram is not linked", async () => {
    findDriverTelegramId.mockResolvedValue(null);
    const response = await POST(post({ id: "stmt1", channel: "telegram" }));
    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({ error: expect.stringMatching(/email instead/i) });
    expect(claimStatementResend).not.toHaveBeenCalled();
    expect(sendStatementTelegram).not.toHaveBeenCalled();
    expect(recordStatementDeliverySuccess).not.toHaveBeenCalled();
  });

  it("does not send twice when the same request is replayed", async () => {
    claimStatementResend.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const first = await POST(post({ id: "stmt1" }));
    const replay = await POST(post({ id: "stmt1" }));
    expect(first.status).toBe(200);
    expect(replay.status).toBe(202);
    expect(await replay.json()).toEqual({ sent: false, duplicate: true });
    expect(sendStatementEmailWithOutcome).toHaveBeenCalledTimes(1);
  });

  it("does not let a replay switch channels to bypass the claim", async () => {
    claimStatementResend.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const first = await POST(post({ id: "stmt1", channel: "email" }));
    const replay = await POST(post({ id: "stmt1", channel: "telegram" }));
    expect(first.status).toBe(200);
    expect(replay.status).toBe(202);
    expect(sendStatementEmailWithOutcome).toHaveBeenCalledTimes(1);
    expect(sendStatementTelegram).not.toHaveBeenCalled();
  });

  it("keeps a failed send claimed because provider timeouts are ambiguous", async () => {
    claimStatementResend.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    sendStatementEmailWithOutcome.mockResolvedValueOnce({
      sent: false,
      attempted: true,
      ambiguous: true,
    });
    const failed = await POST(post({ id: "stmt1" }));
    const retry = await POST(post({ id: "stmt1" }));
    expect(failed.status).toBe(503);
    await expect(failed.json()).resolves.toMatchObject({
      sent: false,
      code: "STATEMENT_DELIVERY_UNCONFIRMED",
      error: expect.stringMatching(/do not resend/i),
    });
    expect(retry.status).toBe(202);
    expect(await retry.json()).toEqual({ sent: false, duplicate: true });
    expect(sendStatementEmailWithOutcome).toHaveBeenCalledTimes(1);
    expect(recordStatementDeliveryFailure).not.toHaveBeenCalled();
    expect(recordStatementDeliverySuccess).not.toHaveBeenCalled();
  });

  it("rejects a missing driver email before taking a delivery claim", async () => {
    readStatementForSettlement.mockResolvedValue({
      ...okRead(),
      driverEmail: null,
    });

    const response = await POST(post({ id: "stmt1" }));

    expect(response.status).toBe(422);
    expect(claimStatementResend).not.toHaveBeenCalled();
    expect(sendStatementEmailWithOutcome).not.toHaveBeenCalled();
  });

  it("rejects a Draft before attempting delivery", async () => {
    readStatementForSettlement.mockResolvedValue(okRead("Draft"));
    const response = await POST(post({ id: "stmt1" }));
    expect(response.status).toBe(409);
    expect(sendStatementEmailWithOutcome).not.toHaveBeenCalled();
  });

  it("returns an actionable failure when the delivery helper sends nothing", async () => {
    sendStatementEmailWithOutcome.mockResolvedValue({
      sent: false,
      attempted: true,
      ambiguous: false,
    });
    const response = await POST(post({ id: "stmt1" }));
    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({ error: expect.stringMatching(/not sent/i) });
    expect(recordStatementDeliveryFailure).toHaveBeenCalledWith(
      "org1",
      "stmt1",
      "123e4567-e89b-42d3-a456-426614174000"
    );
    expect(recordStatementDeliverySuccess).not.toHaveBeenCalled();
  });

  it("does not advise retry when a known-failure terminal receipt cannot commit", async () => {
    sendStatementEmailWithOutcome.mockResolvedValue({
      sent: false,
      attempted: true,
      ambiguous: false,
    });
    recordStatementDeliveryFailure.mockResolvedValue(false);

    const response = await POST(post({ id: "stmt1" }));

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      sent: false,
      code: "STATEMENT_DELIVERY_UNCONFIRMED",
      error: expect.stringMatching(/do not resend/i),
    });
  });

  it("never reports durable success when the provider send succeeds but its receipt fails", async () => {
    recordStatementDeliverySuccess.mockResolvedValue(false);
    const response = await POST(post({ id: "stmt1" }));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      sent: true,
      recorded: false,
      code: "STATEMENT_DELIVERY_RECEIPT_PENDING",
      error: expect.stringMatching(/do not resend/i),
      reference: "123e4567-e89b-42d3-a456-426614174000",
    });
  });

  it("reports an unconfigured production sender before claiming or rendering", async () => {
    emailDeliveryReadiness.mockReturnValue({
      ready: false,
      code: "EMAIL_SENDER_NOT_CONFIGURED",
      message: "Verify a sending domain and set RESEND_FROM.",
    });
    const response = await POST(post({ id: "stmt1", channel: "email" }));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: "Verify a sending domain and set RESEND_FROM.",
      code: "EMAIL_SENDER_NOT_CONFIGURED",
    });
    expect(claimStatementResend).not.toHaveBeenCalled();
    expect(sendStatementEmailWithOutcome).not.toHaveBeenCalled();
  });

  it("refuses a manual email resend when delivery is off for the company", async () => {
    emailDeliveryReadiness.mockReturnValue({ ready: false, code: "EMAIL_DISABLED_FOR_ORG", message: "Email delivery is turned off for this company." });
    const response = await POST(post({ id: "stmt1", channel: "email" }));
    expect(response.status).toBe(409);
    expect(emailDeliveryReadiness).toHaveBeenCalledWith("org1");
    expect(await response.json()).toMatchObject({ code: "EMAIL_DISABLED_FOR_ORG" });
    expect(claimStatementResend).not.toHaveBeenCalled();
    expect(sendStatementEmailWithOutcome).not.toHaveBeenCalled();
  });

  it("fails closed when the role guard rejects the caller", async () => {
    requireRole.mockResolvedValue(
      NextResponse.json({ error: "Forbidden" }, { status: 403 }) as never
    );
    const response = await POST(post({ id: "stmt1" }));
    expect(response.status).toBe(403);
    expect(readStatementForSettlement).not.toHaveBeenCalled();
    expect(sendStatementEmailWithOutcome).not.toHaveBeenCalled();
  });
});
