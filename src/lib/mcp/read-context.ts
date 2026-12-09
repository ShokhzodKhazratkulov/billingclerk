import "server-only";

import type { Prisma } from "@prisma/client";
import { logAction, maskSecrets, type AuditInput } from "@/lib/audit";
import {
  searchLoadCandidatesOrg,
  type LoadSearchResult,
} from "@/lib/search";
import { withOrg } from "@/lib/with-org";
import { inboxSourceLinksForRows } from "@/lib/inbox/source-links";
import type { InboxSourceLink } from "@/lib/inbox/list-types";
import { loadPayerResolution } from "@/lib/recon-agent/payer-alias-store";
import type { McpSession } from "./session";

/** Audit actions are pinned to the same namespace as registered MCP tools. */
export type McpReadAuditAction = `mcp.${string}`;

const READ_METHODS = [
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "count",
  "aggregate",
  "groupBy",
] as const;

type ReadMethod = (typeof READ_METHODS)[number];

/**
 * Explicitly reviewed business models available to read-only MCP tools.
 *
 * Security/auth/audit delegates are intentionally absent. `loadCompensation`
 * is the current Prisma delegate for per-load financial allocation (sometimes
 * described as "load financials" in the MCP plan).
 */
const MCP_READ_MODELS = [
  "load",
  "financials",
  "loadCompensation",
  "settlement",
  "settlementLine",
  "customer",
  "driver",
  "trip",
  // R11: the MCP read surface follows the flip. `agentAction` (now
  // `AgentActionArchive`) is deliberately NOT re-added as an archive delegate —
  // an assistant reading frozen history would answer "what needs me today" from
  // a table that stopped receiving rows at the cutover, which is the most
  // confidently-wrong answer this surface could give.
  "inboxItem",
  "mcpInboxProposal",
  "codCollection",
  "arFollowUp",
  "dunningEvent",
  "paymentEvidence",
  "document",
  "loadInspection",
  "brokerReply",
] as const satisfies readonly (keyof Prisma.TransactionClient)[];

export type McpReadModel = (typeof MCP_READ_MODELS)[number];

export type McpReadDelegate<TDelegate> = Readonly<
  Pick<TDelegate, Extract<keyof TDelegate, ReadMethod>>
>;

/**
 * A deliberately smaller capability than `Prisma.TransactionClient`.
 * Mutation and raw-query members do not exist on the type or runtime object.
 */
export type McpReadDatabase = Readonly<{
  [TModel in McpReadModel]: McpReadDelegate<Prisma.TransactionClient[TModel]>;
}>;

export interface McpReadContext {
  readonly orgId: string;
  readonly db: McpReadDatabase;
  /** Narrow search query that never reads Customer or Driver PII. */
  readonly searchLoadCandidates: (
    rawTerm: string
  ) => Promise<LoadSearchResult>;
  /** Exact, tenant-verified app navigation for Inbox evidence. Gmail links are
   *  emitted only when this connector's human actor may view that mailbox. */
  readonly inboxSourceLinks: (
    rows: readonly {
      id: string;
      proposedArgs: Prisma.JsonValue | null;
      loadId: string | null;
      financialsId: string | null;
      evidenceId: string | null;
    }[]
  ) => Promise<Map<string, InboxSourceLink[]>>;
  /** Current direct customer names plus tenant-scoped learned payer aliases.
   *  The transaction stays private; tools receive only the resolved lookup. */
  readonly payerCustomerByKey: () => Promise<ReadonlyMap<string, string>>;
}

export type McpReadAuditDetails = Readonly<
  Pick<AuditInput, "entityType" | "entityId" | "route" | "ip" | "userAgent"> & {
    /** Validated tool arguments; secret-looking values are masked before audit. */
    inputArgs?: unknown;
  }
>;

function readDelegate<TDelegate extends object>(
  model: McpReadModel,
  delegate: TDelegate
): McpReadDelegate<TDelegate> {
  const facade = Object.create(null) as Record<string, unknown>;

  for (const method of READ_METHODS) {
    const implementation = Reflect.get(delegate, method);
    if (typeof implementation !== "function") {
      throw new Error(`MCP read facade is missing ${model}.${method}`);
    }
    Object.defineProperty(facade, method, {
      configurable: false,
      enumerable: true,
      value: implementation.bind(delegate),
      writable: false,
    });
  }

  return Object.freeze(facade) as McpReadDelegate<TDelegate>;
}

/**
 * Strip a tenant-scoped Prisma transaction down to reviewed read operations.
 * The returned object has a null prototype and contains no reference to `tx`.
 */
export function createMcpReadDatabase(
  tx: Prisma.TransactionClient
): McpReadDatabase {
  const facade = Object.create(null) as Record<string, unknown>;

  for (const model of MCP_READ_MODELS) {
    const delegate = Reflect.get(tx, model);
    if (typeof delegate !== "object" || delegate === null) {
      throw new Error(`MCP read facade is missing Prisma model ${model}`);
    }
    Object.defineProperty(facade, model, {
      configurable: false,
      enumerable: true,
      value: readDelegate(model, delegate),
      writable: false,
    });
  }

  return Object.freeze(facade) as McpReadDatabase;
}

/**
 * Which CREDENTIAL acted, recorded on every MCP audit row.
 *
 * AuditLog's columns already name the human (userId/userEmail/role) — they
 * cannot name the connector. Every reconnect mints a fresh dynamic client
 * registration, so a single owner routinely holds several OAuth clients whose
 * `clientName` is the identical string "Claude"; without the id pair, one
 * connector's reads are indistinguishable from another's. `changes` is a JSON
 * column, so this needs no migration, and `AuditInput["changes"]` already
 * admits a `Record<string, unknown>` alongside the {before,after} shape.
 *
 * clientId and grantId are IDENTIFIERS, not credentials: neither the bearer
 * token, the authorization code, the refresh token, nor a code_verifier is
 * derivable from them, and none of those ever reaches this function.
 */
function credentialAttribution(actor: McpSession) {
  return { clientId: actor.clientId, grantId: actor.grantId };
}

/**
 * Run one MCP read and its audit in the same RLS-scoped transaction. Tool code
 * receives only the restricted facade; `withOrg`, the Prisma transaction, raw
 * SQL, and mutation delegates remain private to this boundary.
 *
 * `actor` is deliberately the full `McpSession` rather than a bare `OrgSession`:
 * attribution is then structural, not a payload a caller can forget to pass.
 */
export async function withMcpReadContext<TResult>(
  actor: McpSession,
  auditAction: McpReadAuditAction,
  read: (context: McpReadContext) => Promise<TResult>,
  auditDetails: McpReadAuditDetails = {}
): Promise<TResult> {
  return withOrg(
    actor.orgId,
    async (tx) => {
      const context: McpReadContext = Object.freeze({
        orgId: actor.orgId,
        db: createMcpReadDatabase(tx),
        searchLoadCandidates: (rawTerm: string) =>
          searchLoadCandidatesOrg(tx, actor.orgId, rawTerm),
        inboxSourceLinks: (
          rows: Parameters<McpReadContext["inboxSourceLinks"]>[0]
        ) =>
          inboxSourceLinksForRows(tx, actor.orgId, rows, actor),
        payerCustomerByKey: async () =>
          (await loadPayerResolution(tx, actor.orgId)).byNameKey,
      });

      const result = await read(context);
      const { inputArgs, ...details } = auditDetails;
      await logAction(
        actor,
        {
          ...details,
          action: auditAction,
          route: details.route ?? "/api/mcp",
          // Unconditional: an argument-free tool (get_cash_position,
          // get_morning_brief) must still say which connector read the books.
          changes: {
            mcp: credentialAttribution(actor),
            ...(inputArgs === undefined
              ? {}
              : { after: maskSecrets(inputArgs) }),
          },
        },
        // Same `tx` the read ran on. AuditLog is RLS-governed and logAction is
        // fail-open, so a bare client here would write NOTHING and raise no
        // error (C-1). The audit row and the read it describes commit together.
        tx
      );
      return result;
    },
    // A tool response may combine several delegates (and find_load uses a
    // page+COUNT pair). One stable snapshot prevents concurrent settlement or
    // invoice writes from producing internally impossible totals.
    { isolationLevel: "RepeatableRead" }
  );
}
