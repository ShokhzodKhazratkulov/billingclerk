import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpSession } from "./session";

const mocks = vi.hoisted(() => ({
  // Declared with logAction's REAL signature (inline import types are erased,
  // so this stays safe inside a hoisted factory). Without the parameters the
  // mock types as a zero-length tuple and `mock.calls.at(-1)?.[1]` — how these
  // tests read back the audit payload — is a compile error rather than the
  // AuditInput it actually is.
  logAction: vi.fn<
    (
      actor: import("@/lib/require-auth").OrgSession,
      input: import("@/lib/audit").AuditInput,
      tx: import("@prisma/client").Prisma.TransactionClient
    ) => Promise<void>
  >(async () => undefined),
  withOrg: vi.fn(),
}));

vi.mock("@/lib/audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/audit")>();
  return { ...actual, logAction: mocks.logAction };
});
vi.mock("@/lib/with-org", () => ({ withOrg: mocks.withOrg }));

// The real one: the mock factory above spreads `importOriginal`, replacing
// only `logAction`, so `maskSecrets` here is production's function.
import { maskSecrets } from "@/lib/audit";
import {
  createMcpReadDatabase,
  withMcpReadContext,
  type McpReadDatabase,
} from "./read-context";

const READ_MODELS = [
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

const loadFindMany = vi.fn(async () => [{ id: "load-1" }]);

function fakeReadDelegate(findMany = vi.fn(async (): Promise<{ id: string }[]> => [])) {
  return {
    findUnique: vi.fn(async () => null),
    findUniqueOrThrow: vi.fn(async () => ({ id: "row-1" })),
    findFirst: vi.fn(async () => null),
    findFirstOrThrow: vi.fn(async () => ({ id: "row-1" })),
    findMany,
    count: vi.fn(async () => 0),
    aggregate: vi.fn(async () => ({})),
    groupBy: vi.fn(async () => []),
    create: vi.fn(async () => ({ id: "forbidden" })),
    update: vi.fn(async () => ({ id: "forbidden" })),
    deleteMany: vi.fn(async () => ({ count: 1 })),
  };
}

function fakeTransaction(): Prisma.TransactionClient {
  const tx: Record<string, unknown> = {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
  };
  for (const model of READ_MODELS) {
    tx[model] = fakeReadDelegate(model === "load" ? loadFindMany : undefined);
  }
  return tx as unknown as Prisma.TransactionClient;
}

/**
 * Two OAuth clients are BOTH named "Claude" in production — every reconnect
 * mints a fresh dynamic registration — so `clientName` cannot tell them apart
 * and only the id pair attributes a row.
 */
const ACTOR: McpSession = {
  userId: "user-1",
  email: "accountant@example.com",
  orgId: "org-1",
  organizationName: "JKX Logistics LLC",
  membershipId: "membership-1",
  role: "accountant",
  clientId: "oauth-client-A",
  grantId: "grant-A",
  capabilities: ["read"],
};

const OTHER_CONNECTOR: McpSession = {
  ...ACTOR,
  clientId: "oauth-client-B",
  grantId: "grant-B",
};

type MutationKey =
  | "create"
  | "createMany"
  | "update"
  | "updateMany"
  | "upsert"
  | "delete"
  | "deleteMany";
const TYPE_HAS_NO_MUTATIONS: Extract<
  keyof McpReadDatabase["load"],
  MutationKey
> extends never
  ? true
  : false = true;
const TYPE_HAS_NO_RAW_ACCESS: Extract<
  keyof McpReadDatabase,
  `$${string}`
> extends never
  ? true
  : false = true;

beforeEach(() => {
  vi.clearAllMocks();
  loadFindMany.mockResolvedValue([{ id: "load-1" }]);
});

describe("MCP read context", () => {
  it("exposes only frozen, null-prototype read delegates at runtime and in its type", async () => {
    const tx = fakeTransaction();
    const db = createMcpReadDatabase(tx);

    expect(TYPE_HAS_NO_MUTATIONS).toBe(true);
    expect(TYPE_HAS_NO_RAW_ACCESS).toBe(true);
    expect(Object.keys(db)).toEqual(READ_MODELS);
    expect(Object.getPrototypeOf(db)).toBeNull();
    expect(Object.isFrozen(db)).toBe(true);
    expect(Reflect.get(db, "$queryRaw")).toBeUndefined();
    expect(Reflect.get(db.load, "create")).toBeUndefined();
    expect(Reflect.get(db.load, "update")).toBeUndefined();
    expect(Reflect.get(db.load, "deleteMany")).toBeUndefined();
    expect(Object.getPrototypeOf(db.load)).toBeNull();
    expect(Object.isFrozen(db.load)).toBe(true);

    await expect(
      db.load.findMany({ where: { orgId: "org-1" }, select: { id: true } })
    ).resolves.toEqual([{ id: "load-1" }]);
    expect(loadFindMany).toHaveBeenCalledWith({
      where: { orgId: "org-1" },
      select: { id: true },
    });
  });

  it("owns the RLS transaction and consumes the registered audit action", async () => {
    const tx = fakeTransaction();
    mocks.withOrg.mockImplementation(
      async (
        orgId: string,
        read: (scopedTx: Prisma.TransactionClient) => Promise<unknown>
      ) => {
        expect(orgId).toBe("org-1");
        return read(tx);
      }
    );

    const result = await withMcpReadContext(
      ACTOR,
      "mcp.find_load",
      async (context) => {
        expect(context.orgId).toBe("org-1");
        expect(Object.isFrozen(context)).toBe(true);
        expect(Reflect.get(context, "tx")).toBeUndefined();
        return { ids: (await context.db.load.findMany({ select: { id: true } })).map(
          (load) => load.id
        ) };
      },
      {
        entityType: "Load",
        inputArgs: { id: "load-1", refreshToken: "must-not-be-audited" },
      }
    );

    expect(result).toEqual({ ids: ["load-1"] });
    expect(mocks.withOrg).toHaveBeenCalledWith(
      "org-1",
      expect.any(Function),
      { isolationLevel: "RepeatableRead" }
    );
    expect(mocks.logAction).toHaveBeenCalledWith(
      ACTOR,
      {
        action: "mcp.find_load",
        changes: {
          // MF-2: WHICH credential read the books, not just which human.
          mcp: { clientId: "oauth-client-A", grantId: "grant-A" },
          after: { id: "load-1", refreshToken: "***redacted***" },
        },
        entityType: "Load",
        route: "/api/mcp",
      },
      // C-1: the audit write receives the SAME RLS-scoped tx the read ran on.
      // A bare client here would write nothing, silently (logAction is
      // fail-open), and the row would vanish with no error.
      tx
    );
  });

  it("attributes the audit row to the acting credential, not merely the human", async () => {
    // Same user, same org, same role, same tool — only the connector differs.
    // Without the id pair these two rows are byte-identical and unattributable.
    const seen: unknown[] = [];
    mocks.withOrg.mockImplementation(
      async (
        _orgId: string,
        read: (scopedTx: Prisma.TransactionClient) => Promise<unknown>
      ) => read(fakeTransaction())
    );

    for (const actor of [ACTOR, OTHER_CONNECTOR]) {
      await withMcpReadContext(actor, "mcp.get_cash_position", async () => ({
        ok: true,
      }));
      seen.push(mocks.logAction.mock.calls.at(-1)?.[1]);
    }

    expect(seen).toEqual([
      {
        action: "mcp.get_cash_position",
        route: "/api/mcp",
        // Unconditional: an argument-free tool passes NO inputArgs, and must
        // still say which connector acted. Attribution cannot be conditional
        // on the tool happening to take arguments.
        changes: { mcp: { clientId: "oauth-client-A", grantId: "grant-A" } },
      },
      {
        action: "mcp.get_cash_position",
        route: "/api/mcp",
        changes: { mcp: { clientId: "oauth-client-B", grantId: "grant-B" } },
      },
    ]);
  });

  it("carries request origin into the audit row without leaking bearer material", async () => {
    const tx = fakeTransaction();
    mocks.withOrg.mockImplementation(
      async (
        _orgId: string,
        read: (scopedTx: Prisma.TransactionClient) => Promise<unknown>
      ) => read(tx)
    );

    await withMcpReadContext(
      ACTOR,
      "mcp.find_load",
      async () => ({ ok: true }),
      { ip: "203.0.113.7", userAgent: "claude-connector/1.0", route: "/api/mcp" }
    );

    const audited = mocks.logAction.mock.calls.at(-1)?.[1];
    expect(audited).toMatchObject({
      ip: "203.0.113.7",
      userAgent: "claude-connector/1.0",
      changes: { mcp: { clientId: "oauth-client-A", grantId: "grant-A" } },
    });
    // clientId/grantId are IDENTIFIERS. No bearer token, authorization code,
    // refresh token, or code_verifier is derivable from them — and the session
    // object handed to the audit layer never carries one.
    expect(Object.keys(ACTOR)).not.toContain("accessToken");
    expect(JSON.stringify(audited)).not.toMatch(
      /accessToken|refreshToken|code_verifier|authorization/i
    );
  });

  it("survives the real maskSecrets on the way into the column", () => {
    // Every other test in this file MOCKS logAction, so none of them exercises
    // the masking that logAction applies before the JSON is written
    // (audit.ts:136). `SECRET_KEY_RE` (audit.ts:17) matches `client[_-]?secret`
    // — `clientId` is a near-miss. If that regex were ever broadened, or the
    // field renamed toward it, attribution would silently persist as
    // "***redacted***" and EVERY mocked assertion above would still pass while
    // the production column went blind. This pins the real function.
    // MEASURED: this is the actual output, not a prediction.
    expect(
      maskSecrets({ mcp: { clientId: "oauth-client-A", grantId: "grant-A" } })
    ).toEqual({ mcp: { clientId: "oauth-client-A", grantId: "grant-A" } });
  });

  it("does not write a success audit when the read fails", async () => {
    const tx = fakeTransaction();
    mocks.withOrg.mockImplementation(
      async (
        _orgId: string,
        read: (scopedTx: Prisma.TransactionClient) => Promise<unknown>
      ) => read(tx)
    );

    await expect(
      withMcpReadContext(ACTOR, "mcp.find_load", async () => {
        throw new Error("read failed");
      })
    ).rejects.toThrow("read failed");
    expect(mocks.logAction).not.toHaveBeenCalled();
  });
});
