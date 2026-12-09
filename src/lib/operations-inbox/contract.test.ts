import { describe, expect, it } from "vitest";
import { operationsMessageInputSchema } from "@/lib/mobile/operations-contract";
import {
  OPERATIONS_INBOX_VIEW_ROLES,
  operationsInboxConversationStatus,
  operationsInboxSendBaseSchema,
  operationsInboxSendSchema,
  operationsInboxViewRoles,
} from "./contract";

const VALID_REQUEST_ID = "web-inbox-0001";

function send(overrides: Record<string, unknown> = {}) {
  return operationsInboxSendSchema.safeParse({
    requestId: VALID_REQUEST_ID,
    body: "Heading to the yard now.",
    ...overrides,
  });
}

describe("OPERATIONS_INBOX_VIEW_ROLES", () => {
  it("is exactly the office set the send server enforces", () => {
    expect([...OPERATIONS_INBOX_VIEW_ROLES]).toEqual([
      "owner",
      "admin",
      "dispatcher",
    ]);
  });

  it("excludes accountant, driver and readonly", () => {
    for (const role of ["accountant", "driver", "readonly"]) {
      expect(OPERATIONS_INBOX_VIEW_ROLES as readonly string[]).not.toContain(role);
    }
  });

  it("hands requireRole a MUTABLE copy, never the frozen source", () => {
    const roles = operationsInboxViewRoles();
    expect(roles).toEqual([...OPERATIONS_INBOX_VIEW_ROLES]);
    roles.push("accountant");
    // Mutating the copy must not widen who may act.
    expect([...OPERATIONS_INBOX_VIEW_ROLES]).toEqual([
      "owner",
      "admin",
      "dispatcher",
    ]);
  });
});

describe("operationsInboxConversationStatus", () => {
  it("narrows the stored string to the wire union", () => {
    expect(operationsInboxConversationStatus("Active")).toBe("Active");
    expect(operationsInboxConversationStatus("Archived")).toBe("Archived");
  });

  it("reads any unknown/drifted value as Active, the writer's default", () => {
    for (const value of ["", "active", "ARCHIVED", "Snoozed", "archived"]) {
      expect(operationsInboxConversationStatus(value)).toBe("Active");
    }
  });
});

describe("operationsInboxSendSchema — requestId shares the native rule", () => {
  it("is the SAME schema object the native outbox validates against", () => {
    // Not "an equivalent regex": the identity check is what makes a change to
    // the mobile rule impossible to miss here (C-73).
    expect(operationsInboxSendBaseSchema.shape.requestId).toBe(
      operationsMessageInputSchema.shape.requestId
    );
  });

  it("rejects a requestId that is too short, too long, or oddly charactered", () => {
    // Every case carries a valid target so the ONLY thing under test is the id.
    const withTarget = (requestId: string) => send({ requestId, driverId: "drv1" });
    expect(withTarget("short").success).toBe(false);
    expect(withTarget("a".repeat(121)).success).toBe(false);
    expect(withTarget("has spaces here").success).toBe(false);
    expect(withTarget("web/inbox/0001").success).toBe(false);
    expect(withTarget("web-inbox_0001:a.b").success).toBe(true);
  });
});

describe("operationsInboxSendSchema — body", () => {
  it("accepts 1..2000 trimmed characters and trims on the way through", () => {
    const parsed = send({ body: "  hello  ", driverId: "drv1" });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.body).toBe("hello");
    expect(send({ body: "x".repeat(2_000), driverId: "drv1" }).success).toBe(true);
  });

  it("rejects an empty, whitespace-only, or over-long body", () => {
    expect(send({ body: "", driverId: "drv1" }).success).toBe(false);
    expect(send({ body: "   ", driverId: "drv1" }).success).toBe(false);
    expect(send({ body: "x".repeat(2_001), driverId: "drv1" }).success).toBe(false);
  });

  it("shares the native body bounds exactly", () => {
    const native = operationsMessageInputSchema.safeParse({
      requestId: VALID_REQUEST_ID,
      driverId: "drv1",
      body: "x".repeat(2_001),
    });
    expect(native.success).toBe(false);
    expect(send({ body: "x".repeat(2_001), driverId: "drv1" }).success).toBe(false);
  });
});

describe("operationsInboxSendSchema — strict keys", () => {
  it("rejects an unknown key rather than ignoring it", () => {
    const parsed = send({ driverId: "drv1", authorRole: "owner" });
    expect(parsed.success).toBe(false);
  });
});

describe("operationsInboxSendSchema — exactly one addressing mode", () => {
  it("accepts a conversation on its own", () => {
    expect(send({ conversationId: "conv1" }).success).toBe(true);
  });

  it("accepts a driver, a load, or both", () => {
    expect(send({ driverId: "drv1" }).success).toBe(true);
    expect(send({ loadId: "load1" }).success).toBe(true);
    expect(send({ driverId: "drv1", loadId: "load1" }).success).toBe(true);
  });

  it("rejects a body with NO target at all", () => {
    const parsed = send();
    expect(parsed.success).toBe(false);
    expect(parsed.success === false && parsed.error.issues[0]?.message).toContain(
      "Choose a conversation, a driver, or a load"
    );
  });

  it("rejects a conversation sent together with a driver or a load", () => {
    // The conversation already names both. Accepting and silently ignoring a
    // second target is input the server takes and does not act on.
    for (const extra of [{ driverId: "drv1" }, { loadId: "load1" }]) {
      const parsed = send({ conversationId: "conv1", ...extra });
      expect(parsed.success).toBe(false);
      expect(
        parsed.success === false && parsed.error.issues[0]?.message
      ).toContain("not both");
    }
  });

  it("rejects blank-string targets instead of treating them as absent", () => {
    expect(send({ driverId: "" }).success).toBe(false);
    expect(send({ conversationId: "   " }).success).toBe(false);
  });
});
