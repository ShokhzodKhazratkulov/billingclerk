import { describe, expect, it, vi } from "vitest";
import { executeInboxAction } from "./executor";

const BASE = {
  orgId: "org-1",
  itemId: "item-1",
  actionId: "pipeline.acknowledge_alarm",
  requestId: "request-1",
  args: { note: "Checked the Gmail intake receipt." },
  expectedVersion: 1,
  expectedFingerprint: "fp-1",
  now: new Date("2026-08-20T14:00:00.000Z"),
} as const;

describe("executeInboxAction MCP attribution boundary", () => {
  it("rejects an MCP actor without an exact client and grant before resolution", async () => {
    const resolve = vi.fn();
    const result = executeInboxAction(
      {
        ...BASE,
        actor: {
          orgId: "org-1",
          userId: "user-1",
          email: "owner@example.com",
          role: "owner",
          channel: "mcp",
          clientId: null,
          grantId: null,
        },
      },
      { resolve }
    );
    await expect(result).rejects.toMatchObject({
      code: "actor_credential_mismatch",
    });
    expect(resolve).not.toHaveBeenCalled();
  });

  it("rejects connector credentials attached to a non-MCP channel", async () => {
    const resolve = vi.fn();
    const result = executeInboxAction(
      {
        ...BASE,
        actor: {
          orgId: "org-1",
          userId: "user-1",
          email: "owner@example.com",
          role: "owner",
          channel: "web",
          clientId: "client-1",
          grantId: "grant-1",
        },
      },
      { resolve }
    );
    await expect(result).rejects.toMatchObject({
      code: "actor_credential_mismatch",
    });
    expect(resolve).not.toHaveBeenCalled();
  });
});
