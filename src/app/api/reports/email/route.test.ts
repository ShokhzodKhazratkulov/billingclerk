import { vi, describe, it, expect, beforeEach } from "vitest";

/**
 * POST /api/reports/email — review-before-send delivery route. Pins:
 *  - role gate + rate limit before any work
 *  - zod rejects a bad recipient / requestId / junk dims with a clean 400
 *  - rows mode: the CSV comes from the SAME runner + rowsToCsv projection the
 *    preview used; title reaches the sender SANITIZED
 *  - delivery statuses map to 200 sent / 200 duplicate / 502 send_failed
 */
const session = { orgId: "org1", role: "accountant", email: "acct@org.com", userId: "u1" };
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

const checkRateLimit = vi.fn<(...args: unknown[]) => Promise<{ ok: boolean }>>();
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => checkRateLimit(...a),
  rateLimitedResponse: () => new Response(JSON.stringify({ error: "rate" }), { status: 429 }),
}));

const runRowReport =
  vi.fn<(...args: unknown[]) => Promise<{ rows: unknown[]; truncated: boolean; notices: string[] }>>();
vi.mock("@/lib/report-run", () => ({
  runRowReport: (...a: unknown[]) => runRowReport(...a),
  REPORT_ROW_CAP: 5000,
}));

const queryRaw = vi.fn(async () => [] as unknown[]);
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) => fn({ $queryRaw: queryRaw }),
}));

const sendReportEmail =
  vi.fn<(...args: unknown[]) => Promise<{ status: "sent" | "duplicate" | "send_failed" | "send_unconfirmed" }>>();
vi.mock("@/lib/report-email", () => ({
  sendReportEmail: (...a: unknown[]) => sendReportEmail(...a),
}));

import { NextRequest, NextResponse } from "next/server";
import { POST } from "./route";
import { requireRole } from "@/lib/require-role";

const mockRequireRole = requireRole as unknown as ReturnType<typeof vi.fn>;

const VALID = {
  fields: ["loadNumber", "rate"],
  filters: {},
  to: "boss@org.com",
  title: "Weekly revenue",
  requestId: "0b8f39a1-63c2-4f7e-9f43-1c2d3e4f5a6b",
};

function req(body: unknown) {
  return new NextRequest("http://x/api/reports/email", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

const ROW = {
  id: "l1", loadNumber: "L-1", status: "Delivered", origin: null, destination: null,
  vehicleInfo: null, vin: null, vehicleCount: null, pickupDate: null,
  deliveryDate: null, createdAt: "2026-07-01T00:00:00.000Z", paymentTerms: null,
  customerName: "Acme", driver: null, customer: null,
  financials: { grossRate: 100_00, grossRateBasis: "confirmed", driverPay: 80_00, netProfit: 20_00, invoiceStatus: "Sent", invoiceNumber: "INV-1", dueDate: null, paidDate: null },
};

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireRole.mockImplementation(async () => session);
  checkRateLimit.mockResolvedValue({ ok: true });
  runRowReport.mockResolvedValue({ rows: [ROW], truncated: false, notices: [] });
  sendReportEmail.mockResolvedValue({ status: "sent" });
});

describe("gates", () => {
  it("403s on role denial before any run or send", async () => {
    mockRequireRole.mockResolvedValue(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    const res = await POST(req(VALID));
    expect(res.status).toBe(403);
    expect(requireRole).toHaveBeenCalledWith(["admin", "accountant"]);
    expect(runRowReport).not.toHaveBeenCalled();
    expect(sendReportEmail).not.toHaveBeenCalled();
  });

  it("shares the reportRun rate-limit bucket (an email IS a report run)", async () => {
    checkRateLimit.mockResolvedValue({ ok: false });
    const res = await POST(req(VALID));
    expect(res.status).toBe(429);
    expect(checkRateLimit).toHaveBeenCalledWith("reportRun", "org1");
    expect(sendReportEmail).not.toHaveBeenCalled();
  });

  it.each([
    ["bad recipient", { ...VALID, to: "not-an-email" }],
    ["bad requestId", { ...VALID, requestId: "nope" }],
    ["junk groupBy dim", { ...VALID, groupBy: ["month", "evil"] }],
    ["no fields", { ...VALID, fields: [] }],
  ])("400s on %s without sending", async (_label, body) => {
    const res = await POST(req(body));
    expect(res.status).toBe(400);
    expect(sendReportEmail).not.toHaveBeenCalled();
  });
});

describe("rows mode", () => {
  it("emails the runner's rows as CSV with the SANITIZED title", async () => {
    const res = await POST(req({ ...VALID, title: "  Weekly\r\nrevenue  " }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: true, duplicate: false });

    expect(runRowReport).toHaveBeenCalledWith("org1", VALID.filters);
    const [actor, args] = sendReportEmail.mock.calls[0] as unknown as [
      typeof session,
      { to: string; vm: { reportTitle: string; mode: string; senderEmail: string }; csv: string; requestId: string },
    ];
    expect(actor).toBe(session);
    expect(args.to).toBe("boss@org.com");
    expect(args.vm).toEqual({ reportTitle: "Weekly revenue", mode: "rows", senderEmail: "acct@org.com" });
    expect(args.requestId).toBe(VALID.requestId);
    // The CSV is the registry projection of the runner's rows.
    expect(args.csv).toContain("Order ID");
    expect(args.csv).toContain("L-1");
    expect(args.csv).toContain("100.00"); // cents → decimal dollars in rowsToCsv
  });

  it("refuses to email a report whose money failed validation (never blank cells unexplained)", async () => {
    runRowReport.mockResolvedValue({
      rows: [ROW],
      truncated: false,
      notices: ["Report Trip trip-1 compensation does not reconcile"],
    });
    const res = await POST(req(VALID));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/failed validation/);
    expect(sendReportEmail).not.toHaveBeenCalled();
  });

  it("400s when every requested field is unknown (no scan, no send)", async () => {
    const res = await POST(req({ ...VALID, fields: ["ghost"] }));
    expect(res.status).toBe(400);
    expect(runRowReport).not.toHaveBeenCalled();
    expect(sendReportEmail).not.toHaveBeenCalled();
  });
});

describe("summary mode", () => {
  it("aggregates via the shared SQL builder and emails the summary CSV", async () => {
    queryRaw.mockResolvedValue([
      { month: "2026-07-01", grossCents: BigInt(100_00), driverPayCents: BigInt(80_00), netCents: BigInt(20_00), loadCount: BigInt(2) },
    ]);
    const res = await POST(req({ ...VALID, groupBy: ["month"] }));
    expect(res.status).toBe(200);
    const args = (sendReportEmail.mock.calls[0] as unknown[])[1] as { vm: { mode: string }; csv: string };
    expect(args.vm.mode).toBe("summary");
    expect(args.csv).toContain(
      "Month,Direct-load gross,Direct-load carrier pay,Direct-load contribution,Direct loads"
    );
    expect(runRowReport).not.toHaveBeenCalled();
  });
});

describe("delivery statuses", () => {
  it("duplicate → 200 with duplicate:true (no error, nothing re-sent)", async () => {
    sendReportEmail.mockResolvedValue({ status: "duplicate" });
    const res = await POST(req(VALID));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: false, duplicate: true });
  });

  it("send_failed → 502 and says nothing was delivered", async () => {
    sendReportEmail.mockResolvedValue({ status: "send_failed" });
    const res = await POST(req(VALID));
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toContain("Nothing was delivered");
  });

  it("send_unconfirmed → 502 warning the human to check before re-sending (never 'try again')", async () => {
    sendReportEmail.mockResolvedValue({ status: "send_unconfirmed" });
    const res = await POST(req(VALID));
    expect(res.status).toBe(502);
    const msg = ((await res.json()) as { error: string }).error;
    expect(msg).toContain("did not confirm delivery");
    expect(msg).not.toContain("try again");
  });
});
