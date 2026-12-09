import { vi, describe, it, expect, beforeEach } from "vitest";

/**
 * sendReportEmail — the claim → send → ledger spine. Pins:
 *  - duplicate claim (unique violation) short-circuits BEFORE any transport
 *  - DEFINITIVE non-send (attempted=false) releases the claim (retry-safe);
 *    AMBIGUOUS failure (attempted=true) KEEPS it — a replayed identical
 *    request must collapse to duplicate, never double-send (gatekeep H1)
 *  - success writes the ledger + audit and reports sent
 */
const create = vi.fn(async () => ({}));
const deleteMany = vi.fn(async () => ({ count: 1 }));
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, fn: (tx: unknown) => unknown) =>
    fn({ notificationLog: { create, deleteMany } }),
}));
const sendEmail =
  vi.fn<(...args: unknown[]) => Promise<{ ok: boolean; messageId: string | null; attempted: boolean }>>();
vi.mock("@/lib/email", () => ({ sendEmail: (...a: unknown[]) => sendEmail(...a) }));
const logAction = vi.fn<(...args: unknown[]) => Promise<object>>();
vi.mock("@/lib/audit", () => ({ logAction: (...a: unknown[]) => logAction(...a) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { sendReportEmail } from "./report-email";
import type { OrgSession } from "@/lib/require-auth";

const actor: OrgSession = { userId: "u1", email: "acct@org.com", orgId: "org1", role: "accountant" };
const args = {
  to: "boss@org.com",
  vm: { reportTitle: "Weekly revenue", mode: "summary" as const, senderEmail: "acct@org.com" },
  csv: "a,b\n1,2",
  requestId: "req-1",
};

class UniqueViolation extends Error {
  code = "P2002";
}
vi.mock("@/lib/prisma-errors", () => ({
  isUniqueViolation: (e: unknown) => (e as { code?: string })?.code === "P2002",
}));

beforeEach(() => {
  vi.clearAllMocks();
  create.mockResolvedValue({});
  sendEmail.mockResolvedValue({ ok: true, messageId: "m1", attempted: true });
  logAction.mockResolvedValue({});
});

describe("sendReportEmail", () => {
  it("claims with the USER-scoped key, sends the shared-builder content, records success", async () => {
    const result = await sendReportEmail(actor, args);
    expect(result).toEqual({ status: "sent" });

    // Claim first, user-scoped.
    const claim = (create.mock.calls[0] as unknown[])[0] as { data: { kind: string; dedupeKey: string } };
    expect(claim.data.kind).toBe("report-email-send");
    expect(claim.data.dedupeKey).toBe("u1:req-1");

    // The outbound content is the SAME pure builder the dialog previewed.
    const [to, subject, body, options] = sendEmail.mock.calls[0] as unknown as [string, string, string, { orgId: string; attachments: { filename: string; content: Buffer }[] }];
    expect(options.orgId).toBe(actor.orgId);
    expect(to).toBe("boss@org.com");
    expect(subject).toBe("Report: Weekly revenue");
    expect(body).toContain("Reviewed and sent by: acct@org.com");
    expect(options.attachments[0].filename).toBe("weekly-revenue.csv");
    expect(options.attachments[0].content.toString("utf8")).toBe("a,b\n1,2");

    // Success ledger + audit trail.
    const success = (create.mock.calls[1] as unknown[])[0] as { data: { kind: string } };
    expect(success.data.kind).toBe("report-email-sent");
    expect(logAction).toHaveBeenCalledTimes(1);
  });

  it("a duplicate requestId short-circuits BEFORE any transport", async () => {
    create.mockRejectedValueOnce(new UniqueViolation("dup"));
    const result = await sendReportEmail(actor, args);
    expect(result).toEqual({ status: "duplicate" });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it("a DEFINITIVE non-send (attempted=false) releases the claim — requestId stays retry-safe", async () => {
    sendEmail.mockResolvedValueOnce({ ok: false, messageId: null, attempted: false });
    const result = await sendReportEmail(actor, args);
    expect(result).toEqual({ status: "send_failed" });
    expect(deleteMany).toHaveBeenCalledWith({
      where: { orgId: "org1", kind: "report-email-send", dedupeKey: "u1:req-1" },
    });
    expect(logAction).not.toHaveBeenCalled();
  });

  it("an AMBIGUOUS failure (attempted=true) KEEPS the claim — a replay collapses to duplicate, never a double-send", async () => {
    sendEmail.mockResolvedValueOnce({ ok: false, messageId: null, attempted: true });
    const result = await sendReportEmail(actor, args);
    expect(result).toEqual({ status: "send_unconfirmed" });
    expect(deleteMany).not.toHaveBeenCalled();
    expect(logAction).not.toHaveBeenCalled();
  });

  it("a ledger failure never flips a successful send into an error", async () => {
    create
      .mockResolvedValueOnce({}) // claim
      .mockRejectedValueOnce(new Error("db hiccup")); // success ledger
    const result = await sendReportEmail(actor, args);
    expect(result).toEqual({ status: "sent" });
  });
});
