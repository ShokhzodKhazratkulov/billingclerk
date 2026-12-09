import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import type { MobileContext } from "@/lib/mobile/context";

/** Typed with logAction's real arity so `mock.calls[n][1]` (the AuditInput) is
 *  reachable — the whole point of this file. */
const logAction = vi.hoisted(() =>
  vi.fn<(actor: unknown, input: unknown, tx?: unknown) => Promise<void>>(
    async () => {}
  )
);
vi.mock("@/lib/audit", () => ({ logAction }));

import { sendOperationsMessage } from "@/lib/mobile/operations-messaging";
import { OPERATIONS_INBOX_SEND_ROUTE } from "./send";

/**
 * `metadata.route` was added to `sendOperationsMessage` so the WEB transport can
 * stamp its own route on the audit row. The risk that change carries is not the
 * new value — it is the DEFAULT: a caller that omits `route` (every native call
 * site) must keep auditing the exact string the function hard-coded before.
 *
 * This pins the literal, deliberately NOT a constant imported from the module
 * under test: a test that reads the same constant the source reads would agree
 * with itself while the audited value changed (DEFECT_LOG "guard must read
 * code" — a guard that matches its own definition protects nothing).
 *
 * The real web override is proven end to end against PostgreSQL in
 * `operations-inbox.db.test.ts`, which reads the AuditLog row back out of the
 * database — this hand-rolled transaction double pins only the default (C-33:
 * a double degrades in silence, so it may not be the only proof).
 */
const NATIVE_AUDIT_ROUTE = "POST /api/mobile/v1/operations/inbox";

const actor: MobileContext = {
  userId: "user-office",
  email: "dispatch@example.test",
  orgId: "org-1",
  role: "dispatcher",
  driverId: null,
};

function fakeTx() {
  return {
    $executeRaw: vi.fn(async () => 1),
    load: { findFirst: vi.fn(async () => null) },
    driver: {
      findFirst: vi.fn(async () => ({ id: "drv-1", name: "Ravshan" })),
    },
    operationsMessage: {
      findFirst: vi.fn(async () => null),
      create: vi.fn(async () => ({ id: "msg-1" })),
    },
    operationsConversation: {
      upsert: vi.fn(async () => ({ id: "conv-1" })),
    },
    user: { findUnique: vi.fn(async () => ({ name: "Dispatch Desk" })) },
  };
}

function auditInput(): Record<string, unknown> | undefined {
  return logAction.mock.calls.at(-1)?.[1] as Record<string, unknown> | undefined;
}

function auditedRoute(): unknown {
  return auditInput()?.route;
}

describe("sendOperationsMessage — audited route", () => {
  beforeEach(() => {
    logAction.mockClear();
  });

  it("defaults to the NATIVE route string when metadata omits `route`", async () => {
    const tx = fakeTx();
    const result = await sendOperationsMessage(
      actor,
      { requestId: "native-0000001", driverId: "drv-1", body: "hello" },
      { ip: "1.2.3.4", userAgent: "Haulspan/iOS" },
      tx as unknown as Prisma.TransactionClient
    );

    expect(result.ok).toBe(true);
    expect(logAction).toHaveBeenCalledTimes(1);
    expect(auditedRoute()).toBe(NATIVE_AUDIT_ROUTE);
  });

  it("stamps the caller's route when one is supplied", async () => {
    const tx = fakeTx();
    await sendOperationsMessage(
      actor,
      { requestId: "web-00000001", driverId: "drv-1", body: "hello" },
      { route: "POST /api/operations/inbox" },
      tx as unknown as Prisma.TransactionClient
    );

    expect(auditedRoute()).toBe("POST /api/operations/inbox");
  });

  it("is the string the web send module actually passes", () => {
    expect(OPERATIONS_INBOX_SEND_ROUTE).toBe("POST /api/operations/inbox");
  });

  it("leaves the rest of the audit payload untouched", async () => {
    const tx = fakeTx();
    await sendOperationsMessage(
      actor,
      { requestId: "native-0000002", driverId: "drv-1", body: "hello" },
      { ip: "1.2.3.4", userAgent: "Haulspan/iOS" },
      tx as unknown as Prisma.TransactionClient
    );

    const input = auditInput();
    expect(input?.action).toBe("operations.message.send");
    expect(input?.entityType).toBe("OperationsConversation");
    expect(input?.entityId).toBe("conv-1");
    expect(input?.ip).toBe("1.2.3.4");
    expect(input?.userAgent).toBe("Haulspan/iOS");
  });
});
