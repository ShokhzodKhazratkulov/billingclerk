import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpSession } from "./session";

const mocks = vi.hoisted(() => ({
  withOrg: vi.fn(),
  // A single shared mock so every `fakeTransaction()` in a test can be
  // asserted against, even across multiple `withOrg` invocations (F7's
  // "attributes the audit row" test builds a fresh transaction per actor).
  // Explicitly typed (not inferred from the zero-arg default implementation)
  // so `.mock.calls[n][0]` type-checks as the `{ data }` argument it is
  // actually called with.
  auditLogCreate: vi.fn<
    (args: { data: Record<string, unknown> }) => Promise<{ id: string }>
  >(async () => ({ id: "audit-1" })),
}));

vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));

import {
  McpProposalCapabilityDeniedError,
  McpWriteAuthorityDeniedError,
  McpWriteCapabilityDeniedError,
  withMcpProposalContext,
  withMcpWriteContext,
  type McpProposalContext,
  type McpWriteContext,
} from "./write-context";

// Mirrors read-context.test.ts's fakeTransaction: `createMcpWriteDatabase`
// (F5) is built from the exact same read facade, so it needs every model
// `MCP_READ_MODELS` declares or `createMcpReadDatabase` throws.
const WRITE_DB_MODELS = [
  "load",
  "financials",
  "loadCompensation",
  "settlement",
  "settlementLine",
  "customer",
  "driver",
  "trip",
  "inboxItem",
  "mcpInboxProposal",
  "codCollection",
  "arFollowUp",
  "dunningEvent",
  "paymentEvidence",
  "document",
  "loadInspection",
  "brokerReply",
] as const;

function fakeReadDelegate() {
  return {
    findUnique: vi.fn(async () => null),
    findUniqueOrThrow: vi.fn(async () => ({ id: "row-1" })),
    findFirst: vi.fn(async () => null),
    findFirstOrThrow: vi.fn(async () => ({ id: "row-1" })),
    findMany: vi.fn(async () => []),
    count: vi.fn(async () => 0),
    aggregate: vi.fn(async () => ({})),
    groupBy: vi.fn(async () => []),
  };
}

function fakeTransaction(
  authority: {
    grant?: readonly { id: string }[];
    membership?: readonly { role: string; status: string }[];
  } = {}
): Prisma.TransactionClient {
  let authorityRead = 0;
  const tx: Record<string, unknown> = {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(async () => {
      authorityRead += 1;
      return authorityRead % 2 === 1
        ? (authority.grant ?? [{ id: "grant-live" }])
        : (authority.membership ?? [{ role: "owner", status: "active" }]);
    }),
    // F7: `withMcpWriteContext` now writes the audit row DIRECTLY via
    // `tx.auditLog.create` (no `logAction`, no savepoint) — this is the
    // fail-closed insert under test.
    auditLog: { create: mocks.auditLogCreate },
  };
  for (const model of WRITE_DB_MODELS) {
    tx[model] = fakeReadDelegate();
  }
  return tx as unknown as Prisma.TransactionClient;
}

const WRITE_SESSION: McpSession = {
  userId: "user-1",
  email: "owner@example.com",
  orgId: "org-1",
  organizationName: "JKX Logistics LLC",
  membershipId: "membership-1",
  role: "owner",
  clientId: "oauth-client-A",
  grantId: "grant-A",
  capabilities: ["read", "write"],
};

const OTHER_WRITE_CONNECTOR: McpSession = {
  ...WRITE_SESSION,
  clientId: "oauth-client-B",
  grantId: "grant-B",
};

const READ_ONLY_SESSION: McpSession = {
  ...WRITE_SESSION,
  clientId: "oauth-client-C",
  grantId: "grant-C",
  capabilities: ["read"],
};

const PROPOSAL_SESSION: McpSession = {
  ...WRITE_SESSION,
  clientId: "oauth-client-proposal",
  grantId: "grant-proposal",
  capabilities: ["read", "propose"],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auditLogCreate.mockResolvedValue({ id: "audit-1" });
});

describe("withMcpWriteContext", () => {
  it("refuses BEFORE opening a transaction when the grant lacks write", async () => {
    await expect(
      withMcpWriteContext(READ_ONLY_SESSION, "mcp.write_fixture", async () => ({
        ok: true,
      }))
    ).rejects.toBeInstanceOf(McpWriteCapabilityDeniedError);

    expect(mocks.withOrg).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it("carries the structured refusal on the thrown error", async () => {
    const rejection = await withMcpWriteContext(
      READ_ONLY_SESSION,
      "mcp.write_fixture",
      async () => ({ ok: true })
    ).catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(McpWriteCapabilityDeniedError);
    const denied = rejection as McpWriteCapabilityDeniedError;
    expect(denied.refusal).toMatchObject({
      ok: false,
      error: { code: "write_capability_required" },
    });
    expect(denied.refusal.deepLink).toContain("/settings?section=mcp");
    expect(denied.refusal.asOf).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("refuses when the exact grant generation was revoked after session resolution", async () => {
    const tx = fakeTransaction({ grant: [] });
    let writeRan = false;
    mocks.withOrg.mockImplementation(
      async (
        _orgId: string,
        write: (scopedTx: Prisma.TransactionClient) => Promise<unknown>
      ) => write(tx)
    );

    const rejection = await withMcpWriteContext(
      WRITE_SESSION,
      "mcp.write_fixture",
      async () => {
        writeRan = true;
      }
    ).catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(McpWriteAuthorityDeniedError);
    expect((rejection as McpWriteAuthorityDeniedError).refusal).toMatchObject({
      ok: false,
      error: {
        code: "write_authority_changed",
        reason: "grant_revoked_or_changed",
      },
    });
    expect(writeRan).toBe(false);
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it("refuses a live membership role change before the proposal write", async () => {
    const tx = fakeTransaction({
      membership: [{ role: "accountant", status: "active" }],
    });
    let writeRan = false;
    mocks.withOrg.mockImplementation(
      async (
        _orgId: string,
        write: (scopedTx: Prisma.TransactionClient) => Promise<unknown>
      ) => write(tx)
    );

    const rejection = await withMcpWriteContext(
      WRITE_SESSION,
      "mcp.write_fixture",
      async () => {
        writeRan = true;
      }
    ).catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(McpWriteAuthorityDeniedError);
    expect((rejection as McpWriteAuthorityDeniedError).refusal).toMatchObject({
      error: { reason: "membership_role_changed" },
    });
    expect(writeRan).toBe(false);
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it("owns the RLS transaction and consumes the registered audit action", async () => {
    const tx = fakeTransaction();
    mocks.withOrg.mockImplementation(
      async (
        orgId: string,
        write: (scopedTx: Prisma.TransactionClient) => Promise<unknown>
      ) => {
        expect(orgId).toBe("org-1");
        return write(tx);
      }
    );

    const result = await withMcpWriteContext(
      WRITE_SESSION,
      "mcp.write_fixture",
      async (context: McpWriteContext) => {
        expect(context.orgId).toBe("org-1");
        expect(Object.isFrozen(context)).toBe(true);
        // F5: not the full transaction client — a narrowed, read-only-shaped
        // facade over it. No mutation delegate or raw-SQL member exists.
        expect(Reflect.get(context, "tx")).toBeUndefined();
        expect(Reflect.get(context.db, "$queryRaw")).toBeUndefined();
        expect(Reflect.get(context.db.load, "update")).toBeUndefined();
        expect(Reflect.get(context.db.load, "create")).toBeUndefined();
        expect(Reflect.get(context.inboxProposals, "create")).toBeUndefined();
        await expect(context.db.load.findMany({ select: { id: true } })).resolves.toEqual([]);
        return { ok: true };
      },
      { entityType: "Load", inputArgs: { note: "test", refreshToken: "secret" } }
    );

    expect(result).toEqual({ ok: true });
    // No isolationLevel option: mutation workflows keep Postgres's default
    // READ COMMITTED (see write-context.ts's own comment on why).
    expect(mocks.withOrg).toHaveBeenCalledWith("org-1", expect.any(Function));
    // F7: the audit row is written DIRECTLY on the write's own `tx` — same
    // shape `logAction` builds, but with no savepoint protecting it.
    expect(mocks.auditLogCreate).toHaveBeenCalledWith({
      data: {
        orgId: "org-1",
        userId: "user-1",
        userEmail: "owner@example.com",
        role: "owner",
        action: "mcp.write_fixture",
        entityType: "Load",
        entityId: null,
        changes: JSON.stringify({
          mcp: { clientId: "oauth-client-A", grantId: "grant-A" },
          after: { note: "test", refreshToken: "***redacted***" },
        }),
        route: "/api/mcp",
        ip: null,
        userAgent: null,
      },
    });
  });

  it("attributes the audit row to the acting credential, not merely the human", async () => {
    mocks.withOrg.mockImplementation(
      async (
        _orgId: string,
        write: (scopedTx: Prisma.TransactionClient) => Promise<unknown>
      ) => write(fakeTransaction())
    );

    for (const actor of [WRITE_SESSION, OTHER_WRITE_CONNECTOR]) {
      await withMcpWriteContext(actor, "mcp.write_fixture", async () => ({
        ok: true,
      }));
    }

    const seenChanges = mocks.auditLogCreate.mock.calls.map(
      (call) => call[0].data.changes
    );
    expect(seenChanges).toEqual([
      JSON.stringify({ mcp: { clientId: "oauth-client-A", grantId: "grant-A" } }),
      JSON.stringify({ mcp: { clientId: "oauth-client-B", grantId: "grant-B" } }),
    ]);
  });

  it("does not write a success audit when the write fails", async () => {
    const tx = fakeTransaction();
    mocks.withOrg.mockImplementation(
      async (
        _orgId: string,
        write: (scopedTx: Prisma.TransactionClient) => Promise<unknown>
      ) => write(tx)
    );

    await expect(
      withMcpWriteContext(WRITE_SESSION, "mcp.write_fixture", async () => {
        throw new Error("write failed");
      })
    ).rejects.toThrow("write failed");
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it("F7: fails CLOSED — an audit-insert failure propagates rather than being swallowed, taking the write down with it", async () => {
    // `logAction` (audit.ts) would savepoint-protect this and let the caller's
    // transaction commit anyway (fail-open, C-7). `withMcpWriteContext` must
    // NOT do that: a committed write with no audit row is unattributable.
    const tx = fakeTransaction();
    mocks.auditLogCreate.mockRejectedValueOnce(new Error("audit table unavailable"));
    let writeRan = false;
    mocks.withOrg.mockImplementation(
      async (
        _orgId: string,
        write: (scopedTx: Prisma.TransactionClient) => Promise<unknown>
      ) => {
        // Simulate withOrg's real contract: whatever the callback throws
        // propagates out of withOrg too (the transaction rolls back).
        return write(tx);
      }
    );

    await expect(
      withMcpWriteContext(WRITE_SESSION, "mcp.write_fixture", async () => {
        writeRan = true;
        return { ok: true };
      })
    ).rejects.toThrow("audit table unavailable");

    // The write itself DID run (inside the same transaction) — it is the
    // transaction's eventual COMMIT that must not happen, which is withOrg's
    // responsibility once this throw reaches it. This test's job is only to
    // prove the throw is never swallowed here.
    expect(writeRan).toBe(true);
    expect(mocks.auditLogCreate).toHaveBeenCalledOnce();
  });
});

describe("withMcpProposalContext", () => {
  it("refuses View only before opening a transaction", async () => {
    await expect(
      withMcpProposalContext(
        READ_ONLY_SESSION,
        "mcp.propose_fixture",
        async () => ({ ok: true })
      )
    ).rejects.toBeInstanceOf(McpProposalCapabilityDeniedError);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });

  it("exposes proposal creation without proposal completion or operational write", async () => {
    const tx = fakeTransaction();
    mocks.withOrg.mockImplementation(
      async (
        _orgId: string,
        propose: (scopedTx: Prisma.TransactionClient) => Promise<unknown>
      ) => propose(tx)
    );

    await expect(
      withMcpProposalContext(
        PROPOSAL_SESSION,
        "mcp.propose_fixture",
        async (context: McpProposalContext) => {
          expect(Object.isFrozen(context)).toBe(true);
          expect(typeof context.inboxProposals.create).toBe("function");
          expect(
            Reflect.get(context.inboxProposals, "complete")
          ).toBeUndefined();
          expect(Reflect.get(context, "write")).toBeUndefined();
          return { ok: true };
        }
      )
    ).resolves.toEqual({ ok: true });

    const authorityQuery = (
      tx.$queryRaw as unknown as ReturnType<typeof vi.fn>
    ).mock.calls[0];
    expect(authorityQuery).toContain("propose");
    expect(mocks.auditLogCreate).toHaveBeenCalledOnce();
  });

  it("does not let proposal authority enter the operational context", async () => {
    await expect(
      withMcpWriteContext(
        PROPOSAL_SESSION,
        "mcp.write_fixture",
        async () => ({ ok: true })
      )
    ).rejects.toBeInstanceOf(McpWriteCapabilityDeniedError);
    expect(mocks.withOrg).not.toHaveBeenCalled();
  });
});
