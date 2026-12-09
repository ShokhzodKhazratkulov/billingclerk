import { describe, expect, it, vi } from "vitest";
import { PostPaymentError } from "@/lib/payments/payment-errors";

const executeInboxAction = vi.hoisted(() => vi.fn());
vi.mock("@/lib/inbox/executor", () => ({ executeInboxAction }));
vi.mock("@/lib/inbox/actions/catalog", () => ({
  findInboxAction: vi.fn(() => ({ id: "recon.book_payment", label: "Book payment" })),
}));
vi.mock("./inbox-action-policy", () => ({
  hasMcpFullInboxV1Access: vi.fn(() => true),
  isMcpExecutableInboxAction: vi.fn(() => true),
  mcpProposalDecisionRequestId: vi.fn(() => "mcp-proposal:proposal1"),
}));

import { decideMcpInboxProposal } from "./decide-inbox-proposal";

describe("decideMcpInboxProposal — ACC-1 cutover", () => {
  it("returns a structured retryable refusal without completing the proposal", async () => {
    executeInboxAction.mockRejectedValueOnce(new PostPaymentError(
      "cutover_pending",
      "Payment updates are temporarily paused for the ACC-1 release cutover",
    ));
    const read = vi.fn(async () => ({
      id: "proposal1",
      itemId: "item1",
      actionKey: "recon.book_payment",
      actionArgs: {},
      expectedVersion: 1,
      expectedFingerprint: "v1:payment-cutover",
      status: "Proposed",
      commandId: null,
      resultCode: null,
    }));
    const write = vi.fn();

    const result = await decideMcpInboxProposal({
      actor: {
        orgId: "org1",
        userId: "user1",
        email: "owner@example.test",
        role: "owner",
        clientId: "client1",
        grantId: "grant1",
        capabilities: ["inbox:full"],
      } as never,
      proposalId: "proposal1",
      now: new Date("2026-08-31T12:00:00.000Z"),
      read: read as never,
      write: write as never,
    });

    expect(result).toMatchObject({
      ok: false,
      proposalId: "proposal1",
      error: {
        code: "cutover_pending",
        retryAfterSeconds: 30,
      },
    });
    expect(write).not.toHaveBeenCalled();
  });
});
