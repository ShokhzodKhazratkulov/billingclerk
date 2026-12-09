import "server-only";

import type { Prisma } from "@prisma/client";
import { maskSecrets, type AuditInput } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";
import { createMcpReadDatabase, type McpReadDatabase } from "./read-context";
import {
  completeMcpInboxProposal,
  createMcpInboxProposal,
  type CompleteMcpInboxProposalResult,
  type CreateMcpInboxProposalInput,
  type CreateMcpInboxProposalResult,
} from "./inbox-proposals";
import type { McpMutationCapability } from "./capabilities";
import {
  requireMcpMutationCapability,
  type McpCapabilityRefusal,
} from "./session";
import type { McpSession } from "./session";
import { lockMcpMutationAuthority } from "./write-authority";
import { mcpDeepLink } from "./envelope";

/** Audit actions are pinned to the same namespace as registered MCP tools. */
export type McpWriteAuditAction = `mcp.${string}`;

/**
 * The mutation surfaces exposed to capability-gated tool handlers.
 *
 * DELIBERATELY NOT `Prisma.TransactionClient` (F5). The full transaction
 * client exposes `$executeRawUnsafe`/`$queryRawUnsafe` — raw SQL needs zero
 * additional privileges to rewrite the `app.current_org` RLS GUC a
 * tenant-crossing bug would otherwise need real work to reach — and every
 * mutation delegate on the schema, including `tx.auditLog`, `tx.mcpGrant`,
 * and `tx.oauthAccessToken`. A write tool has no legitimate reason to reach
 * any of those directly.
 *
 * The first mutation slice adds only the two exact `inboxProposals` verbs
 * below, split across distinct proposal and operational contexts.
 * The general database member remains the same read-only facade
 * `read-context.ts` builds and reviews. `db.load.update` does not exist on this
 * type any more than it does on `McpReadContext.db`.
 *
 * ALLOWLIST GROWTH RULE: the first PR that ships a real write tool extends
 * this — never the plain `Prisma.TransactionClient` — with exactly the
 * reviewed model+method pair that tool needs (e.g. `codCollection.update`),
 * the same one-reviewed-line-at-a-time discipline `read-context.ts`'s
 * `MCP_READ_MODELS` already uses. Every future MCP write is still expected to
 * delegate into the same `AttentionCommand`/specialist handlers the web UI
 * already uses rather than mutate tables directly from a tool handler; this
 * type is the last-resort backstop for whatever surface that plan settles on,
 * not an invitation to reach for raw Prisma mutation delegates by default.
 */
export type McpWriteDatabase = McpReadDatabase;

function createMcpWriteDatabase(tx: Prisma.TransactionClient): McpWriteDatabase {
  return createMcpReadDatabase(tx);
}

export interface McpWriteContext {
  readonly orgId: string;
  /** See `McpWriteDatabase`'s doc comment for what this can and cannot do. */
  readonly db: McpWriteDatabase;
  /** Exact mutation verbs reviewed for the first MCP write slice. No raw Prisma
   *  delegate escapes this boundary. */
  readonly inboxProposals: Readonly<{
    complete(
      input: { readonly proposalId: string; readonly commandId: string },
      now: Date
    ): Promise<CompleteMcpInboxProposalResult>;
  }>;
}

/** The strictly narrower mutation surface available to a proposal-capable
 * grant. It can create an inert receipt and cannot complete or execute one. */
export interface McpProposalContext {
  readonly orgId: string;
  readonly db: McpWriteDatabase;
  readonly inboxProposals: Readonly<{
    create(
      input: CreateMcpInboxProposalInput,
      now: Date
    ): Promise<CreateMcpInboxProposalResult>;
  }>;
}

export type McpWriteAuditDetails = Readonly<
  Pick<AuditInput, "entityType" | "entityId" | "route" | "ip" | "userAgent"> & {
    /** Validated tool arguments; secret-looking values are masked before audit. */
    inputArgs?: unknown;
  }
>;

/** Base refusal surfaced by either narrow mutation boundary. */
export class McpMutationCapabilityDeniedError extends Error {
  constructor(public readonly refusal: McpCapabilityRefusal) {
    super(refusal.error.message);
    this.name = "McpMutationCapabilityDeniedError";
  }
}

/** Compatibility class retained for callers/tests of the operational boundary. */
export class McpWriteCapabilityDeniedError extends McpMutationCapabilityDeniedError {
  constructor(refusal: McpCapabilityRefusal) {
    super(refusal);
    this.name = "McpWriteCapabilityDeniedError";
  }
}

export class McpProposalCapabilityDeniedError extends McpMutationCapabilityDeniedError {
  constructor(refusal: McpCapabilityRefusal) {
    super(refusal);
    this.name = "McpProposalCapabilityDeniedError";
  }
}

export interface McpWriteAuthorityRefusal extends Record<string, unknown> {
  ok: false;
  error: {
    code: "write_authority_changed";
    message: string;
    reason: string;
  };
  asOf: string;
  deepLink: string;
}

/** A grant revoke or membership/role change won after session resolution but
 *  before the mutation linearized. */
export class McpWriteAuthorityDeniedError extends Error {
  constructor(public readonly refusal: McpWriteAuthorityRefusal) {
    super(refusal.error.message);
    this.name = "McpWriteAuthorityDeniedError";
  }
}

/**
 * Which CREDENTIAL acted, recorded on every MCP audit row. Mirrors
 * `read-context.ts`'s `credentialAttribution` exactly — see its comment for
 * why clientId/grantId (identifiers, never secrets) are required alongside
 * the human actor already named by AuditLog's own columns.
 */
function credentialAttribution(actor: McpSession) {
  return { clientId: actor.clientId, grantId: actor.grantId };
}

/**
 * F7: `logAction` (audit.ts) is deliberately FAIL-OPEN — a savepoint-guarded
 * best-effort insert that swallows its own failure so an ordinary mutation is
 * never torpedoed by an audit-table hiccup (see its own doc comment /
 * DEFECT_LOG C-7). That is the WRONG default for an MCP write: an external
 * connector holding write access with attribution that can silently go
 * missing defeats the entire reason `credentialAttribution` exists. A
 * committed write with a dropped audit row is unattributable — exactly the
 * failure mode the plan's "critical audit" concept (§9) exists to make
 * impossible.
 *
 * This is a MINIMAL fail-closed insert: the SAME row shape `logAction`
 * builds (down to `maskSecrets` on `changes`), but with NO savepoint and NO
 * catch. A DB failure here throws straight out of `withMcpWriteContext`,
 * which propagates out of `withOrg`'s transaction callback and rolls the
 * whole transaction — the write included — back with it. "A committed write
 * without its audit row" becomes impossible by construction, not by
 * discipline.
 *
 * SUPERSEDED AT INTEGRATION: the Needs Attention plan's still-unbuilt
 * critical-audit writer (§9, referenced from audit.ts's own doc comment) is
 * the long-term, shared home for this exact guarantee across every
 * money/effect path, not just MCP. When it ships, this call is expected to
 * move onto it rather than keep its own copy of the row shape.
 */
async function logMcpWriteStrict(
  actor: McpSession,
  input: AuditInput,
  tx: Prisma.TransactionClient
): Promise<void> {
  await tx.auditLog.create({
    data: {
      orgId: actor.orgId,
      userId: actor.userId,
      userEmail: actor.email,
      role: actor.role,
      action: input.action,
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      changes: input.changes ? JSON.stringify(maskSecrets(input.changes)) : null,
      route: input.route ?? null,
      ip: input.ip ?? null,
      userAgent: input.userAgent ?? null,
    },
  });
}

/**
 * Run one MCP write and its audit in the same RLS-scoped transaction. Mirrors
 * `withMcpReadContext`'s transaction and unconditional credential
 * attribution, but the audit half is STRICTER than the read boundary (F7):
 * `withMcpReadContext` still uses fail-open `logAction`, so a lost read audit
 * row is merely an evidence gap. Here, `logMcpWriteStrict` fails CLOSED — an
 * audit-insert failure throws out of the transaction and takes the write down
 * with it, so a committed MCP write with no audit row is impossible rather
 * than merely undesired. Three differences from the read boundary:
 *
 *  - It refuses BEFORE opening a transaction when the acting grant lacks the
 *    tool's declared proposal/write capability (plan §14 rule 13).
 *  - It does not open `RepeatableRead`. That isolation level is reserved for
 *    read-only multi-statement projections (see `withOrg`'s own warning); a
 *    mutation workflow keeps Postgres's default READ COMMITTED so a `FOR
 *    UPDATE` row lock inside `write` sees the winner's committed row on
 *    conflict, exactly like every other mutation transaction in this repo.
 *  - Its audit write is fail-CLOSED (`logMcpWriteStrict`), not fail-open
 *    `logAction`. See that function's doc comment for why.
 *
 * `actor` is deliberately the full `McpSession` rather than a bare
 * `OrgSession`: attribution is then structural, not a payload a caller can
 * forget to pass.
 */
async function withMcpMutationContext<TContext, TResult>(
  actor: McpSession,
  capability: McpMutationCapability,
  auditAction: McpWriteAuditAction,
  createContext: (tx: Prisma.TransactionClient) => TContext,
  mutate: (context: TContext) => Promise<TResult>,
  auditDetails: McpWriteAuditDetails = {}
): Promise<TResult> {
  const refusal = requireMcpMutationCapability(actor, capability);
  if (refusal) {
    throw capability === "propose"
      ? new McpProposalCapabilityDeniedError(refusal)
      : new McpWriteCapabilityDeniedError(refusal);
  }

  return withOrg(actor.orgId, async (tx) => {
    const authority = await lockMcpMutationAuthority(tx, actor, capability);
    if (!authority.ok) {
      throw new McpWriteAuthorityDeniedError({
        ok: false,
        error: {
          code: "write_authority_changed",
          message:
            "This connector's action authority changed before the operation could commit. Reconnect or retry after confirming access.",
          reason: authority.reason,
        },
        asOf: new Date().toISOString(),
        deepLink: mcpDeepLink("/settings?section=mcp"),
      });
    }
    const result = await mutate(createContext(tx));
    const { inputArgs, ...details } = auditDetails;
    await logMcpWriteStrict(
      actor,
      {
        ...details,
        action: auditAction,
        route: details.route ?? "/api/mcp",
        // Unconditional, same as withMcpReadContext: even a future argument-free
        // write must still say which connector acted.
        changes: {
          mcp: credentialAttribution(actor),
          ...(inputArgs === undefined ? {} : { after: maskSecrets(inputArgs) }),
        },
      },
      // Same `tx` the write ran on. AuditLog is RLS-governed, and this insert
      // is fail-CLOSED (F7): a failure here throws, aborting `tx` and
      // rolling the write back with it rather than committing an
      // unattributed write (C-1's "silent write, no error" is exactly what
      // this avoids).
      tx
    );
    return result;
  });
}

export function withMcpProposalContext<TResult>(
  actor: McpSession,
  auditAction: McpWriteAuditAction,
  propose: (context: McpProposalContext) => Promise<TResult>,
  auditDetails: McpWriteAuditDetails = {}
): Promise<TResult> {
  return withMcpMutationContext(
    actor,
    "propose",
    auditAction,
    (tx): McpProposalContext =>
      Object.freeze({
        orgId: actor.orgId,
        db: createMcpWriteDatabase(tx),
        inboxProposals: Object.freeze({
          create: (input: CreateMcpInboxProposalInput, now: Date) =>
            createMcpInboxProposal(tx, actor, now, input),
        }),
      }),
    propose,
    auditDetails
  );
}

export function withMcpWriteContext<TResult>(
  actor: McpSession,
  auditAction: McpWriteAuditAction,
  write: (context: McpWriteContext) => Promise<TResult>,
  auditDetails: McpWriteAuditDetails = {}
): Promise<TResult> {
  return withMcpMutationContext(
    actor,
    "write",
    auditAction,
    (tx): McpWriteContext =>
      Object.freeze({
        orgId: actor.orgId,
        db: createMcpWriteDatabase(tx),
        inboxProposals: Object.freeze({
          complete: (
            input: { readonly proposalId: string; readonly commandId: string },
            now: Date
          ) => completeMcpInboxProposal(tx, actor, now, input),
        }),
      }),
    write,
    auditDetails
  );
}
