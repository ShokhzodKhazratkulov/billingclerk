import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * agent-intake.ts — AI can classify and suggest a Billing record, but it cannot create payment
 * evidence. A booked load rate is not source proof that money moved.
 */
const reasonRemittance = vi.fn();
vi.mock("@/lib/recon-agent/reason", async () => {
  const actual = await vi.importActual<typeof import("./reason")>("./reason");
  return { ...actual, reasonRemittance: (...a: unknown[]) => reasonRemittance(...(a as [])) };
});

vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

// withOrg runs the callback with a tx whose load.findMany returns our candidate loads.
const loadFindMany = vi.fn();
vi.mock("@/lib/with-org", () => ({
  withOrg: (_orgId: string, cb: (tx: unknown) => unknown) => cb({ load: { findMany: (...a: unknown[]) => loadFindMany(...(a as [])) } }),
}));

import {
  AgentIntakeUnavailableError,
  agentIntakeEmail,
  isReconAgentEnabled,
} from "./agent-intake";

const MAIL = { subject: "Transactions Approved", text: "Payment approved for order 1043358 on behalf of Freight Tec." } as never;

const LOAD_CANDIDATE = {
  loadNumber: "1043358",
  vin: null,
  customerName: "Freight Tec Management Group Inc",
  financials: {
    id: "fin_FT",
    grossRate: 70000,
    invoiceAccessorialCents: 0,
    invoiceStatus: "Pending",
  }, // $700 — the invoice face when no accessorial is approved
};

beforeEach(() => {
  vi.clearAllMocks();
  loadFindMany.mockResolvedValue([LOAD_CANDIDATE]);
});

describe("isReconAgentEnabled — the cutover flag", () => {
  it("off by default, on when RECON_AGENT_ENABLED is set", () => {
    delete process.env.RECON_AGENT_ENABLED;
    expect(isReconAgentEnabled()).toBe(false);
    process.env.RECON_AGENT_ENABLED = "1";
    expect(isReconAgentEnabled()).toBe(true);
    delete process.env.RECON_AGENT_ENABLED;
  });
});

describe("agentIntakeEmail — advisory matched payment", () => {
  it("suggests the Billing record without constructing payment evidence from its booked rate", async () => {
    reasonRemittance.mockResolvedValue({
      status: "decided",
      isRemittance: true,
      matchedFinancialsId: "fin_FT",
      payerLabel: "Freight Tec Management Group Inc",
      claimedRef: "1043358",
      confidence: 0.95,
      reasoning: "Payment approval on behalf of Freight Tec; ref matches the load.",
    });
    const out = await agentIntakeEmail("org1", MAIL, "doc1");
    expect(out.reviewRecommended).toBe(true);
    expect(out.matchedLoadNumber).toBe("1043358");
    expect(out.reason).toContain("Confirm the amount and payer against the original email");
    expect(out.reason).not.toContain("$700");
  });

  it("presents the full invoice face to the advisory reasoner", async () => {
    loadFindMany.mockResolvedValue([{
      ...LOAD_CANDIDATE,
      financials: {
        ...LOAD_CANDIDATE.financials,
        invoiceAccessorialCents: 25000,
      },
    }]);
    reasonRemittance.mockResolvedValue({
      status: "decided",
      isRemittance: false,
      matchedFinancialsId: null,
      payerLabel: null,
      claimedRef: null,
      confidence: 0.9,
      reasoning: "No source-stated payment amount.",
    });

    await agentIntakeEmail("org1", MAIL, "doc1");

    expect(reasonRemittance.mock.calls[0][1]).toEqual([
      expect.objectContaining({ financialsId: "fin_FT", grossCents: 95000 }),
    ]);
  });
});

describe("agentIntakeEmail — the safe non-payment + no-match paths", () => {
  it("not a remittance → NO intake call, no card", async () => {
    reasonRemittance.mockResolvedValue({
      status: "decided",
      isRemittance: false,
      matchedFinancialsId: null,
      payerLabel: null,
      claimedRef: null,
      confidence: 0.9,
      reasoning: "Pickup schedule notice, not a payment.",
    });
    const out = await agentIntakeEmail("org1", MAIL, "doc1");
    expect(out.reviewRecommended).toBe(false);
  });

  it("a possible payment with no matched load recommends source review without inventing facts", async () => {
    reasonRemittance.mockResolvedValue({
      status: "decided",
      isRemittance: true,
      matchedFinancialsId: null,
      payerLabel: "Some Broker",
      claimedRef: "999999",
      confidence: 0.6,
      reasoning: "A payment, but no candidate load matched.",
    });
    const out = await agentIntakeEmail("org1", MAIL, "doc1");
    expect(out.reviewRecommended).toBe(true);
    expect(out.matchedLoadNumber).toBeUndefined();
    expect(out.reason).toContain("could not connect it to a Billing record");
  });

  it("legacy mode keeps unavailable reasoning fail-soft", async () => {
    reasonRemittance.mockResolvedValue({
      status: "unavailable",
      isRemittance: false,
      matchedFinancialsId: null,
      payerLabel: null,
      claimedRef: null,
      confidence: 0,
      reasoning: "reasoning unavailable",
    });
    const out = await agentIntakeEmail("org1", MAIL, "doc1");
    expect(out.status).toBe("unavailable");
    expect(out.reviewRecommended).toBe(false);
  });

  it("strict durable mode throws when reasoning is unavailable", async () => {
    reasonRemittance.mockResolvedValue({
      status: "unavailable",
      isRemittance: false,
      matchedFinancialsId: null,
      payerLabel: null,
      claimedRef: null,
      confidence: 0,
      reasoning: "reasoning unavailable",
    });

    await expect(
      agentIntakeEmail("org1", MAIL, "doc1", { failureMode: "throw" })
    ).rejects.toBeInstanceOf(AgentIntakeUnavailableError);
  });

  it("strict durable mode throws on a tenant DB failure while legacy mode stays fail-soft", async () => {
    loadFindMany.mockRejectedValue(new Error("database unavailable"));

    await expect(agentIntakeEmail("org1", MAIL, "doc1")).resolves.toMatchObject({
      status: "unavailable",
      reviewRecommended: false,
    });
    await expect(
      agentIntakeEmail("org1", MAIL, "doc1", { failureMode: "throw" })
    ).rejects.toBeInstanceOf(AgentIntakeUnavailableError);
    expect(reasonRemittance).not.toHaveBeenCalled();
  });
});

describe("agentIntakeEmail — quoted-reply safety", () => {
  const DUNNING_ECHO = {
    subject: "RE: Unpaid invoice notice",
    text: [
      "paperwork was received 8/4. Please check your triumph pay account",
      "",
      "From: JKX Logistics <jkxlogistics@gmail.com>",
      "Sent: Monday, August 4, 2026 9:12 AM",
      "To: operations@directconnectlogistix.com",
      "Subject: Unpaid invoice notice",
      "",
      "- Load 5682436: $450.00, due Jul 17, 2026",
      "Total outstanding: $950.00",
    ].join("\n"),
  } as never;

  it("the reasoner and candidate builder read STRIPPED text — our own quoted dunning line never reaches them", async () => {
    reasonRemittance.mockResolvedValue({
      status: "decided",
      isRemittance: false,
      matchedFinancialsId: null,
      payerLabel: null,
      claimedRef: null,
      confidence: 0,
      reasoning: "no payment statement",
    });
    await agentIntakeEmail("org1", DUNNING_ECHO, "doc1");
    const text = reasonRemittance.mock.calls[0][0] as string;
    // The reply's own words survive; everything under the Outlook header block is cut.
    expect(text).toContain("triumph pay");
    expect(text).not.toContain("5682436");
    expect(text).not.toContain("$450.00");
  });

});
