import { describe, it, expect, vi, beforeEach } from "vitest";
import type { StatementVM } from "@/lib/statement";

// Mock every collaborator so sendStatementEmail's ORCHESTRATION is what's under
// test (not the real DB read / renderer / mailer). Each is a fresh spy per test
// via beforeEach reset. Mirrors invoice-email.test.ts.
const readStatementForSettlement = vi.fn();
const renderStatementPdf = vi.fn();
const sendEmail = vi.fn();
const statementEmailEnabled = vi.fn();
const captureError = vi.fn();
const claimAutomaticStatementDelivery = vi.fn();
const recordStatementDeliveryFailure = vi.fn();
const recordStatementDeliverySuccess = vi.fn();

vi.mock("@/lib/statement-read", () => ({
  readStatementForSettlement: (...a: unknown[]) => readStatementForSettlement(...a),
  isStatementDeliverable: (status: string) => status === "Finalized" || status === "Paid",
}));
vi.mock("@/lib/pdf/statement-pdf", () => ({
  renderStatementPdf: (...a: unknown[]) => renderStatementPdf(...a),
}));
vi.mock("@/lib/email", () => ({
  sendEmail: (...a: unknown[]) => sendEmail(...a),
}));
vi.mock("@/lib/delivery-prefs", () => ({
  statementEmailEnabled: (...a: unknown[]) => statementEmailEnabled(...a),
}));
vi.mock("@/lib/observe", () => ({
  captureError: (...a: unknown[]) => captureError(...a),
}));
vi.mock("@/lib/statement-resend", () => ({
  claimAutomaticStatementDelivery: (...a: unknown[]) => claimAutomaticStatementDelivery(...a),
  recordStatementDeliveryFailure: (...a: unknown[]) => recordStatementDeliveryFailure(...a),
  recordStatementDeliverySuccess: (...a: unknown[]) => recordStatementDeliverySuccess(...a),
}));

import { sendAutomaticStatementEmail, sendStatementEmail } from "./statement-email";

const VM: StatementVM = {
  header: {
    driver: { name: "Pat Driver", address: null, type: "Company Driver", contractPercent: 70, unitNumber: "T-9" },
    company: { name: "Acme Logistics LLC", address: null, phone: null, usDot: null, mcNumber: null, logoUrl: null },
    ytd: { grossCents: 0, payoutCents: 0, netPayCents: 0 },
  },
  meta: {
    statementNumber: 7,
    payrollId: "2026-27",
    workPeriodLabel: "Jun 29, 2026 – Jul 5, 2026",
    totalTrips: 2,
    totalVehicles: 2,
    totalMiles: 900,
    milesCoverageLabel: "2 of 2 loads carry miles",
  },
  moneySummary: {
    carryAware: true,
    loadGrossCents: 300000,
    earningCents: 300000,
    recurringCents: 0,
    deductionsCents: 50000,
    codCollectedCents: 0,
    otherEarningsCents: 0,
    netPayCents: 250050,
    previousBalanceCents: 0,
    closingBalanceCents: 0,
    payoutCents: 250050,
  },
  trips: [],
  tripRows: [{
    tripId: "trip-1",
    tripNumber: "T-2041",
    completedAt: "2026-07-05T18:00:00.000Z",
    grossCents: 300000,
    driverEarningCents: 250050,
    contributionCents: 49950,
    payBasisLabel: "83.35% of Trip gross",
    vehicleCount: 2,
    pickupCount: 2,
    deliveryCount: 2,
    brokerCount: 1,
    loads: [{ loadId: "load-1", loadNumber: "L-1", customerName: "Broker" }],
  }],
  deductions: [],
  recurring: [],
  codCollected: [],
  otherEarnings: [],
  codPolicyLabel: "Off",
};

/** A readStatementForSettlement "ok" result with a driver email on file. */
function okRead(
  over: Partial<{ vm: StatementVM; driverEmail: string | null; settlementStatus: string }> = {}
) {
  return {
    status: "ok" as const,
    vm: VM,
    driverEmail: "pat@driver.example",
    settlementStatus: "Finalized",
    ...over,
  };
}

const PDF = Buffer.from("%PDF-1.7 fake bytes");

describe("sendStatementEmail", () => {
  beforeEach(() => {
    readStatementForSettlement.mockReset();
    renderStatementPdf.mockReset();
    sendEmail.mockReset();
    statementEmailEnabled.mockReset();
    captureError.mockReset();
    claimAutomaticStatementDelivery.mockReset();
    recordStatementDeliveryFailure.mockReset();
    recordStatementDeliverySuccess.mockReset();
    claimAutomaticStatementDelivery.mockResolvedValue(true);
    recordStatementDeliveryFailure.mockResolvedValue(true);
    recordStatementDeliverySuccess.mockResolvedValue(true);
    // Defaults for the happy path — individual tests override.
    statementEmailEnabled.mockResolvedValue(true);
    readStatementForSettlement.mockResolvedValue(okRead());
    renderStatementPdf.mockResolvedValue(PDF);
    // sendEmail now returns { ok, messageId } (R1); sendStatementEmail reads .ok.
    sendEmail.mockResolvedValue({
      ok: true,
      messageId: null,
      attempted: true,
      ambiguous: false,
    });
  });

  it("happy path: renders the PDF and emails it to the driver with the statement-number filename", async () => {
    const ok = await sendAutomaticStatementEmail("org1", "stmt1");
    expect(ok).toBe(true);

    // The renderer got the exact VM from the shared read.
    expect(renderStatementPdf).toHaveBeenCalledWith(VM);

    // Recipient, subject, and attachment (filename + the EXACT buffer, passed
    // through untouched) are what we asserted.
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const [to, subject, body, options] = sendEmail.mock.calls[0];
    expect(options.orgId).toBe("org1");
    expect(to).toBe("pat@driver.example");
    expect(subject).toBe("Settlement statement #7 from Acme Logistics LLC");
    expect(body).toContain("$2,500.50"); // formatUSD over the VM's integer-cents payout
    expect(body).toContain("Jun 29, 2026 – Jul 5, 2026"); // work period
    expect(options.html).toContain("$2,500.50");
    expect(options.html).toContain("This email does not confirm that a payment has been sent.");
    expect(options.attachments).toHaveLength(1);
    expect(options.attachments[0].filename).toBe("7.pdf");
    expect(options.attachments[0].content).toBe(PDF); // same buffer, not re-encoded here
    expect(claimAutomaticStatementDelivery).toHaveBeenCalledWith(
      "org1",
      "stmt1",
      "auto-finalize"
    );
    expect(recordStatementDeliverySuccess).toHaveBeenCalledWith("org1", "stmt1", "auto-finalize", "email");
  });

  it("falls back to the work-period label in subject/filename when no statement number", async () => {
    const noNumVm: StatementVM = { ...VM, meta: { ...VM.meta, statementNumber: null } };
    readStatementForSettlement.mockResolvedValue(okRead({ vm: noNumVm }));
    const ok = await sendStatementEmail("org1", "stmt1");
    expect(ok).toBe(true);
    const [, subject, , options] = sendEmail.mock.calls[0];
    expect(subject).toBe("Settlement statement Jun 29, 2026 – Jul 5, 2026 from Acme Logistics LLC");
    // Filename falls back to the settlement id when there is no number.
    expect(options.attachments[0].filename).toBe("stmt1.pdf");
  });

  it("skips (returns false, no send) when the org opted out of statement auto-email", async () => {
    statementEmailEnabled.mockResolvedValue(false);
    const ok = await sendStatementEmail("org1", "stmt1");
    expect(ok).toBe(false);
    expect(readStatementForSettlement).not.toHaveBeenCalled(); // short-circuits before the read
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("manual resend bypasses only the auto-email preference", async () => {
    statementEmailEnabled.mockResolvedValue(false);
    const ok = await sendStatementEmail("org1", "stmt1", { manual: true });
    expect(ok).toBe(true);
    expect(statementEmailEnabled).not.toHaveBeenCalled();
    expect(readStatementForSettlement).toHaveBeenCalled();
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(recordStatementDeliverySuccess).not.toHaveBeenCalled();
  });

  it.each(["Draft", "Voided"])("never sends a %s statement", async (settlementStatus) => {
    readStatementForSettlement.mockResolvedValue(okRead({ settlementStatus }));
    const ok = await sendStatementEmail("org1", "stmt1", { manual: true });
    expect(ok).toBe(false);
    expect(renderStatementPdf).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("skips when the driver has no email on file (nothing to send to)", async () => {
    readStatementForSettlement.mockResolvedValue(okRead({ driverEmail: null }));
    const ok = await sendStatementEmail("org1", "stmt1");
    expect(ok).toBe(false);
    expect(renderStatementPdf).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("skips a whitespace-only email (treated as no email)", async () => {
    readStatementForSettlement.mockResolvedValue(okRead({ driverEmail: "   " }));
    const ok = await sendStatementEmail("org1", "stmt1");
    expect(ok).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("skips when the settlement is not found (read returns not_found)", async () => {
    readStatementForSettlement.mockResolvedValue({ status: "not_found" });
    const ok = await sendStatementEmail("org1", "stmt1");
    expect(ok).toBe(false);
    expect(renderStatementPdf).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("propagates sendEmail's own false (a mail outage) as a false return, still no throw", async () => {
    sendEmail.mockResolvedValue({
      ok: false,
      messageId: null,
      attempted: true,
      ambiguous: false,
    });
    const ok = await sendStatementEmail("org1", "stmt1");
    expect(ok).toBe(false);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(recordStatementDeliverySuccess).not.toHaveBeenCalled();
  });

  it("NEVER throws: an unexpected failure inside (e.g. the read rejects) returns false and captures", async () => {
    readStatementForSettlement.mockRejectedValue(new Error("withOrg rejected under rls_app"));
    const ok = await sendStatementEmail("org1", "stmt1");
    expect(ok).toBe(false); // did not propagate
    expect(captureError).toHaveBeenCalledTimes(1);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("NEVER throws: a renderer crash is caught, returns false, captures", async () => {
    renderStatementPdf.mockRejectedValue(new Error("react-pdf blew up"));
    const ok = await sendStatementEmail("org1", "stmt1");
    expect(ok).toBe(false);
    expect(captureError).toHaveBeenCalledTimes(1);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("records a known auto-send failure so a later manual request can retry", async () => {
    sendEmail.mockResolvedValue({
      ok: false,
      messageId: null,
      attempted: true,
      ambiguous: false,
    });

    await expect(sendAutomaticStatementEmail("org1", "stmt1")).resolves.toBe(false);

    expect(recordStatementDeliveryFailure).toHaveBeenCalledWith(
      "org1",
      "stmt1",
      "auto-finalize"
    );
  });

  it("keeps an ambiguous auto-send claim unmatched to prevent duplicate delivery", async () => {
    sendEmail.mockResolvedValue({
      ok: false,
      messageId: null,
      attempted: true,
      ambiguous: true,
    });

    await expect(sendAutomaticStatementEmail("org1", "stmt1")).resolves.toBe(false);

    expect(recordStatementDeliveryFailure).not.toHaveBeenCalled();
    expect(recordStatementDeliverySuccess).not.toHaveBeenCalled();
  });

  it("escalates when an automatic known-failure receipt cannot commit", async () => {
    sendEmail.mockResolvedValue({
      ok: false,
      messageId: null,
      attempted: true,
      ambiguous: false,
    });
    recordStatementDeliveryFailure.mockResolvedValue(false);

    await expect(sendAutomaticStatementEmail("org1", "stmt1")).resolves.toBe(false);

    expect(captureError).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Automatic statement delivery outcome could not be recorded",
      }),
      expect.objectContaining({
        scope: "statement-email.auto.failure-receipt",
        extra: {
          orgId: "org1",
          settlementId: "stmt1",
          requestId: "auto-finalize",
        },
      })
    );
  });

  it("does not report automatic delivery when the success receipt cannot commit", async () => {
    recordStatementDeliverySuccess.mockResolvedValue(false);

    await expect(sendAutomaticStatementEmail("org1", "stmt1")).resolves.toBe(false);

    expect(recordStatementDeliverySuccess).toHaveBeenCalledTimes(1);
    expect(recordStatementDeliveryFailure).not.toHaveBeenCalled();
  });
});
