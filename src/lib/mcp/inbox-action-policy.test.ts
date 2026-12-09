import { describe, expect, it } from "vitest";
import { INBOX_ACTION_IDS } from "@/lib/inbox/actions/catalog";
import {
  MCP_FULL_INBOX_V1_ACTIONS,
  MCP_LIMITED_INBOX_ACTIONS,
  hasMcpFullInboxV1Access,
  isMcpExecutableInboxAction,
} from "./inbox-action-policy";

const LIMITED = ["read", "propose", "write"] as const;
const FULL = [
  "read",
  "propose",
  "write",
  "full_inbox_v1",
] as const;

describe("MCP Inbox action policy", () => {
  it("keeps Limited actions on the one low-risk acknowledgement", () => {
    expect(MCP_LIMITED_INBOX_ACTIONS).toEqual([
      "pipeline.acknowledge_alarm",
    ]);
    expect(
      isMcpExecutableInboxAction("pipeline.acknowledge_alarm", LIMITED)
    ).toBe(true);
    expect(isMcpExecutableInboxAction("recon.book_payment", LIMITED)).toBe(
      false
    );
    expect(isMcpExecutableInboxAction("ar.send_dunning", LIMITED)).toBe(false);
  });

  it("covers every action registered when Full Inbox v1 was authorized", () => {
    expect([...MCP_FULL_INBOX_V1_ACTIONS].sort()).toEqual(
      [...INBOX_ACTION_IDS].sort()
    );
    for (const actionId of MCP_FULL_INBOX_V1_ACTIONS) {
      expect(isMcpExecutableInboxAction(actionId, FULL)).toBe(true);
    }
  });

  it("does not let a legacy write grant impersonate Full access", () => {
    expect(hasMcpFullInboxV1Access(LIMITED)).toBe(false);
    expect(hasMcpFullInboxV1Access(FULL)).toBe(true);
  });

  it("does not automatically authorize an action outside the frozen v1 list", () => {
    expect(isMcpExecutableInboxAction("future.delete_everything", FULL)).toBe(
      false
    );
  });
});
