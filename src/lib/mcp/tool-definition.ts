import "server-only";

import { z } from "zod";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { Role } from "@/lib/role-types";
import {
  assertValidMcpOutputAllowlist,
  type McpOutputAllowlist,
} from "./envelope";
import type {
  McpReadAuditDetails,
  McpReadContext,
} from "./read-context";
import type { McpSession } from "./session";
import type { McpMutationCapability } from "./capabilities";
import type {
  McpWriteAuditDetails,
  McpWriteContext,
  McpProposalContext,
} from "./write-context";

export const MCP_LIST_TOTALS_INSTRUCTION =
  "Do not sum or recompute these values yourself; use the totals field.";

export type McpToolKind = "list" | "detail" | "write";

/**
 * A tool declares only WHAT it read. Who acted (clientId/grantId), where from
 * (ip/userAgent), which route, and with which arguments are all bound by the
 * registry from the authenticated session and the transport request — a tool
 * cannot supply, forge, or suppress them.
 */
type McpToolReadAuditDetails = Omit<
  McpReadAuditDetails,
  "inputArgs" | "route" | "ip" | "userAgent"
>;

/** Same narrowing as `McpToolReadAuditDetails`, mirrored for the write boundary. */
type McpToolWriteAuditDetails = Omit<
  McpWriteAuditDetails,
  "inputArgs" | "route" | "ip" | "userAgent"
>;

export interface McpToolContext {
  session: McpSession;
  /**
   * The only Phase 0 data capability. The registry binds the declared audit
   * action and validated input before a handler can enter the RLS transaction.
   */
  read<TResult>(
    operation: (context: McpReadContext) => Promise<TResult>,
    auditDetails?: McpToolReadAuditDetails
  ): Promise<TResult>;
  /** Persist an inert proposal only. Present exclusively on a write-kind tool
   * whose required capability is `propose`; this context cannot execute an
   * Inbox action or complete a proposal. */
  propose?<TResult>(
    operation: (context: McpProposalContext) => Promise<TResult>,
    auditDetails?: McpToolWriteAuditDetails
  ): Promise<TResult>;
  /**
   * The operational mutation context. Present ONLY when the registry has
   * already confirmed that this tool declares and the grant holds `write`.
   * Proposal-only tools receive `propose()` instead, so their handler cannot
   * reach this surface. A "list"/"detail" tool receives neither. Mirrors `read()`'s
   * binding: the registry supplies the audit action, the RLS-scoped
   * transaction, and unconditional credential attribution.
   */
  write?<TResult>(
    operation: (context: McpWriteContext) => Promise<TResult>,
    auditDetails?: McpToolWriteAuditDetails
  ): Promise<TResult>;
  /** Exact proposal-scoped execution verb. Present only on decide_proposal,
   *  registry-bound after live role and grant-capability checks. */
  decideInboxProposal?(
    proposalId: string,
    now: Date
  ): Promise<Record<string, unknown>>;
}

export interface McpToolDefinition {
  name: string;
  title: string;
  kind: McpToolKind;
  /**
   * Explicit MCP safety metadata. The protocol defaults are intentionally
   * conservative (`readOnlyHint=false`, `destructiveHint=true`,
   * `openWorldHint=true`), so omitting this object makes a harmless TMS read
   * look like a destructive external action to clients such as ChatGPT.
   */
  annotations: Readonly<Required<ToolAnnotations>>;
  /** Required for every write-kind tool and structurally enforced before its
   * handler runs. `propose` and `write` receive different mutation contexts. */
  requiredCapability?: McpMutationCapability;
  description: string;
  inputSchema: z.ZodType<Record<string, unknown>>;
  outputAllowlist: McpOutputAllowlist;
  auditAction: `mcp.${string}`;
  minRole: readonly Role[];
  acceptsFreeText: boolean;
  /**
   * Optional privacy projection for the retained AuditLog input snapshot.
   * The handler still receives the fully validated input. Use this when a tool
   * accepts third-party evidence whose identifiers or amounts must not become
   * a second durable copy merely because an MCP read is audited.
   */
  auditInput?: (input: Record<string, unknown>) => unknown;
  handler: (
    input: Record<string, unknown>,
    context: McpToolContext
  ) => Promise<Record<string, unknown>>;
}

type TypedToolDefinition<TSchema extends z.ZodType<Record<string, unknown>>> =
  Omit<
    McpToolDefinition,
    "annotations" | "inputSchema" | "handler" | "auditInput"
  > & {
    inputSchema: TSchema;
    auditInput?: (input: z.output<TSchema>) => unknown;
    handler: (
      input: z.output<TSchema>,
      context: McpToolContext
    ) => Promise<Record<string, unknown>>;
  };

const TOOL_NAME = /^[a-z][a-z0-9_]*$/;

/**
 * Produce a complete annotation set from the server-enforced tool class.
 *
 * Read tools are closed-world, repeatable TMS queries. Proposal tools add an
 * inert, deduplicated record inside Haulspan. Operational tools may change
 * money or send Gmail, so they are conservatively marked destructive and
 * open-world even when a particular proposal resolves to a smaller effect.
 */
export function mcpToolAnnotations(
  definition: Pick<McpToolDefinition, "kind" | "requiredCapability">
): Readonly<Required<ToolAnnotations>> {
  if (definition.kind !== "write") {
    return Object.freeze({
      title: "",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
  }
  if (definition.requiredCapability === "propose") {
    return Object.freeze({
      title: "",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
  }
  return Object.freeze({
    title: "",
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  });
}

/** Preserve each handler's inferred Zod input behind one erased registry type. */
export function defineMcpTool<
  TSchema extends z.ZodType<Record<string, unknown>>,
>(definition: TypedToolDefinition<TSchema>): McpToolDefinition {
  if (!TOOL_NAME.test(definition.name)) {
    throw new Error(`Invalid MCP tool name: ${definition.name}`);
  }
  if (definition.auditAction !== `mcp.${definition.name}`) {
    throw new Error(
      `MCP audit action for ${definition.name} must be mcp.${definition.name}`
    );
  }
  if (definition.minRole.length === 0) {
    throw new Error(`MCP tool ${definition.name} must declare minRole`);
  }
  if (definition.kind === "write" && !definition.requiredCapability) {
    throw new Error(
      `MCP write tool ${definition.name} must declare requiredCapability`
    );
  }
  if (definition.kind !== "write" && definition.requiredCapability) {
    throw new Error(
      `MCP read tool ${definition.name} cannot declare requiredCapability`
    );
  }
  assertValidMcpOutputAllowlist(definition.outputAllowlist);

  const annotations = {
    ...mcpToolAnnotations(definition),
    title: definition.title,
  };
  const {
    handler,
    auditInput,
    ...definitionWithoutGenericCallbacks
  } = definition;

  return Object.freeze({
    ...definitionWithoutGenericCallbacks,
    annotations: Object.freeze(annotations),
    outputAllowlist: Object.freeze([...definition.outputAllowlist]),
    minRole: Object.freeze([...definition.minRole]),
    ...(auditInput
      ? {
          auditInput: (input: Record<string, unknown>) =>
            auditInput(input as z.output<TSchema>),
        }
      : {}),
    handler: (input: Record<string, unknown>, context: McpToolContext) =>
      handler(input as z.output<TSchema>, context),
  });
}
