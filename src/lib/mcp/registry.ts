import "server-only";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { OAuthAccessToken } from "better-auth/plugins";
import { clientIp } from "@/lib/client-ip";
import { captureError } from "@/lib/observe";
import type { Role } from "@/lib/role-types";
import {
  withMcpReadContext,
  type McpReadAuditDetails,
} from "./read-context";
import {
  isMcpSessionError,
  requireMcpMutationCapability,
  resolveMcpSession,
  type McpSession,
  type McpSessionError,
} from "./session";
import {
  assertValidMcpToolOutput,
  filterMcpOutput,
  mcpDeepLink,
} from "./envelope";
import {
  McpMutationCapabilityDeniedError,
  McpWriteAuthorityDeniedError,
  withMcpProposalContext,
  withMcpWriteContext,
} from "./write-context";
import type {
  McpToolContext,
  McpToolDefinition,
} from "./tool-definition";
import { createGetBrokerDossierTool } from "./tools/broker-dossier";
import { createGetAccessContextTool } from "./tools/access-context";
import { createGetCashPositionTool } from "./tools/cash-position";
import { createGetChaseListTool } from "./tools/chase-list";
import { createFindLoadTool } from "./tools/find-load";
import { createGetLoadPacketTool } from "./tools/load-packet";
import { createPreviewBillingAuditTool } from "./tools/billing-audit";
import { createGetMorningBriefTool } from "./tools/morning-brief";
import { createListPendingProposalsTool } from "./tools/list-pending-proposals";
import { createProposeActionTool } from "./tools/propose-action";
import { createDecideProposalTool } from "./tools/decide-proposal";
import { decideMcpInboxProposal } from "./decide-inbox-proposal";

export {
  defineMcpTool,
  MCP_LIST_TOTALS_INSTRUCTION,
} from "./tool-definition";
export type {
  McpToolContext,
  McpToolDefinition,
  McpToolKind,
} from "./tool-definition";

export type McpBearerToken = OAuthAccessToken & { mcpGrantId?: unknown };

/** Complete connector surface, ordered from bounded reads to explicit writes. */
export const MCP_TOOL_DEFINITIONS: readonly McpToolDefinition[] = Object.freeze([
  createGetAccessContextTool(),
  createFindLoadTool(),
  createGetLoadPacketTool(),
  createPreviewBillingAuditTool(),
  createGetCashPositionTool(),
  createGetChaseListTool(),
  createGetMorningBriefTool(),
  createGetBrokerDossierTool(),
  createListPendingProposalsTool(),
  createProposeActionTool(),
  createDecideProposalTool(),
]);

export interface McpDispatchFailure extends Record<string, unknown> {
  ok: false;
  error: {
    code:
      | "unauthorized"
      | "unknown_tool"
      | "forbidden"
      | "invalid_input"
      | "invalid_output"
      | "internal_error";
    message: string;
    reason?: McpSessionError["code"];
    issues?: readonly { path: string; message: string }[];
  };
  asOf: string;
  deepLink: string;
}

export type McpDispatchResult = Record<string, unknown> | McpDispatchFailure;

type McpSessionResolver = (
  token: McpBearerToken
) => Promise<McpSession | McpSessionError>;

export interface McpDispatcherOptions {
  tools?: readonly McpToolDefinition[];
  resolveSession?: McpSessionResolver;
  now?: () => Date;
}

function failure(
  code: McpDispatchFailure["error"]["code"],
  message: string,
  now: () => Date,
  details: Pick<McpDispatchFailure["error"], "reason" | "issues"> = {}
): McpDispatchFailure {
  return {
    ok: false,
    error: { code, message, ...details },
    asOf: now().toISOString(),
    deepLink: mcpDeepLink("/settings?section=mcp"),
  };
}

function roleAllowed(role: Role, allowed: readonly Role[]): boolean {
  return role === "owner" || allowed.includes(role);
}

function capabilityAllowed(
  session: Pick<McpSession, "capabilities">,
  tool: McpToolDefinition
): boolean {
  return (
    tool.kind !== "write" ||
    (tool.requiredCapability !== undefined &&
      session.capabilities.includes(tool.requiredCapability))
  );
}

/**
 * The structural mutation-capability gate (F2 / plan §14 rule 13). Called at
 * BOTH live entry points — `createMcpDispatcher`'s `dispatch()` and
 * `registerMcpToolsForSession`'s per-call handler — immediately after the
 * role gate and before any tool code runs, so a `kind: "write"` tool can
 * never execute under an insufficient grant even if a future handler forgets
 * its own capability check. Declaring `kind: "write"` alone was
 * previously decorative: nothing upstream of the handler consulted it.
 *
 * Returns the refusal UNFILTERED (a plain `Record<string, unknown>`, not run
 * through `filterMcpOutput`) — see F3: a tool's own `outputAllowlist` was
 * built for its success shape and may not declare `ok`/`error.code`/
 * `error.message` at all, which would silently strip the refusal down to
 * `{asOf, deepLink}` and report success. This refusal is server-built from
 * `requireMcpMutationCapability` with no untrusted content, so bypassing the
 * allowlist here is safe: there is nothing an attacker-controlled tool
 * argument could have injected into it.
 */
function mutationCapabilityRefusal(
  tool: McpToolDefinition,
  session: McpSession,
  now: () => Date
): Record<string, unknown> | null {
  if (tool.kind !== "write") return null;
  if (!tool.requiredCapability) {
    throw new Error(
      `MCP write tool ${tool.name} has no required capability after registration`
    );
  }
  return requireMcpMutationCapability(
    session,
    tool.requiredCapability,
    now
  );
}

function indexTools(tools: readonly McpToolDefinition[]) {
  const byName = new Map<string, McpToolDefinition>();
  for (const tool of tools) {
    if (byName.has(tool.name)) {
      throw new Error(`Duplicate MCP tool name: ${tool.name}`);
    }
    byName.set(tool.name, tool);
  }
  return byName;
}

/**
 * A connector's User-Agent is attacker-controlled and unbounded on the wire,
 * while `AuditLog.userAgent` is an unbounded TEXT column on a retained table.
 * Normalize before storage: strip anything non-printable so a crafted header
 * cannot forge line structure in a log viewer or CSV export, collapse
 * whitespace, then cap the length. Real agent strings run ~120 characters, so
 * 256 identifies the connector without letting one header write a megabyte per
 * tool call. Same treatment as `sanitizeReportTitle`
 * (src/lib/report-email-shared.ts:36) gives a mail subject.
 */
const MAX_AUDIT_USER_AGENT = 256;

function normalizeAuditUserAgent(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    // Allowlist, not a control-character denylist: RFC 9110 field values are
    // ASCII, so anything outside printable SPACE..TILDE becomes a space.
    // MEASURED: the fetch stack rejects CR/LF/NUL in a header value before we
    // ever see it, but TAB, DEL and multi-byte UTF-8 pass straight through —
    // and this guarantee should not depend on the transport keeping its half of
    // the bargain, so the allowlist covers all of them.
    .replace(/[^ -~]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_AUDIT_USER_AGENT)
    .trim();
  return cleaned || undefined;
}

/**
 * Where the call came from, derived once per tool call from the transport
 * request. `clientIp` is the repository's shared normalizer — it takes the
 * first x-forwarded-for hop and rejects anything that is not a plausible IP
 * literal, so a spoofed header cannot smuggle text into the audit row. This is
 * audit annotation only and is never an authorization input.
 */
function requestOrigin(
  request: Request
): Pick<McpReadAuditDetails, "ip" | "userAgent"> {
  const ip = clientIp(request);
  const userAgent = normalizeAuditUserAgent(request.headers.get("user-agent"));
  return { ...(ip ? { ip } : {}), ...(userAgent ? { userAgent } : {}) };
}

async function executeAuthorizedTool(
  tool: McpToolDefinition,
  parsedInput: Record<string, unknown>,
  context: { session: McpSession; request: Request },
  now: () => Date
): Promise<McpDispatchResult> {
  const origin = requestOrigin(context.request);
  let candidate: Record<string, unknown>;
  try {
    const auditedInput = tool.auditInput
      ? tool.auditInput(parsedInput)
      : parsedInput;
    const read: McpToolContext["read"] = (operation, auditDetails = {}) => {
      // Strip the transport keys from the tool's bag BEFORE merging. Spread
      // order alone is not enough: `requestOrigin` returns CONDITIONAL keys —
      // it omits `ip` when there is no forwarded-for header, and `userAgent`
      // when the header is absent — so a cast-smuggled value would survive
      // the later spread precisely when the transport gave us nothing to
      // overwrite it with. `McpToolReadAuditDetails` omits both keys, so this
      // is unreachable through the typed API; deleting them makes the
      // guarantee absolute rather than dependent on which headers arrived.
      // Phase 1's write tools inherit this exact shape.
      const toolDetails: Record<string, unknown> = { ...auditDetails };
      delete toolDetails.ip;
      delete toolDetails.userAgent;
      return withMcpReadContext(context.session, tool.auditAction, operation, {
        ...toolDetails,
        inputArgs: auditedInput,
        route: "/api/mcp",
        ...origin,
      });
    };
    const propose: NonNullable<McpToolContext["propose"]> = (
      operation,
      auditDetails = {}
    ) => {
      const toolDetails: Record<string, unknown> = { ...auditDetails };
      delete toolDetails.ip;
      delete toolDetails.userAgent;
      return withMcpProposalContext(
        context.session,
        tool.auditAction,
        operation,
        {
          ...toolDetails,
          inputArgs: auditedInput,
          route: "/api/mcp",
          ...origin,
        }
      );
    };
    const write: NonNullable<McpToolContext["write"]> = (
      operation,
      auditDetails = {}
    ) => {
      const toolDetails: Record<string, unknown> = { ...auditDetails };
      delete toolDetails.ip;
      delete toolDetails.userAgent;
      return withMcpWriteContext(context.session, tool.auditAction, operation, {
        ...toolDetails,
        inputArgs: auditedInput,
        route: "/api/mcp",
        ...origin,
      });
    };
    const handlerContext: McpToolContext = {
      session: context.session,
      read,
      // The registry binds exactly one mutation context after checking the
      // tool's declared capability. Proposal tools never receive the executor
      // context; operational tools never receive the proposal-creation verb.
      ...(tool.requiredCapability === "propose" ? { propose } : {}),
      ...(tool.requiredCapability === "write"
        ? {
            write,
            ...(tool.name === "decide_proposal"
              ? {
                  decideInboxProposal: (proposalId: string, at: Date) =>
                    decideMcpInboxProposal({
                      actor: context.session,
                      proposalId,
                      now: at,
                      read,
                      write,
                    }),
                }
              : {}),
          }
        : {}),
    };
    candidate = await tool.handler(parsedInput, handlerContext);
  } catch (error) {
    // F3(b) defense-in-depth: a handler that calls `withMcpWriteContext`
    // directly (bypassing `context.write`) without its own capability check
    // — e.g. `write-context.sdk.test.ts`'s fixture — must still surface the
    // structured refusal rather than a generic internal_error. The dispatch
    // gate (`mutationCapabilityRefusal`) already makes this unreachable through
    // the registry's own entry points; this catch covers a handler reaching
    // `withMcpWriteContext` some other way.
    if (error instanceof McpMutationCapabilityDeniedError) {
      return error.refusal;
    }
    if (error instanceof McpWriteAuthorityDeniedError) {
      return error.refusal;
    }
    captureError(error, {
      scope: "mcp.dispatch.handler",
      extra: { tool: tool.name },
    });
    return failure(
      "internal_error",
      "The tool could not complete the request.",
      now
    );
  }

  try {
    // R5 is enforced here even if a future handler forgets to call an
    // envelope helper. Declaring an allowlist without applying it at this
    // final dispatch boundary is documentation, not a data-leak control.
    const output = filterMcpOutput(candidate, tool.outputAllowlist);
    assertValidMcpToolOutput(output, {
      kind: tool.kind,
      allowlist: tool.outputAllowlist,
    });
    return output;
  } catch (error) {
    captureError(error, {
      scope: "mcp.dispatch.invalid-output",
      extra: { tool: tool.name },
    });
    return failure(
      "invalid_output",
      "The tool could not produce a verifiable response.",
      now
    );
  }
}

/**
 * Create a dispatcher whose security order is fixed: live grant/membership
 * resolution → role gate → write-capability gate → input validation →
 * handler. A forbidden or capability-insufficient caller can never reach a
 * tool handler even if that handler later forgets its own guard.
 */
export function createMcpDispatcher(options: McpDispatcherOptions = {}) {
  const tools = options.tools ?? MCP_TOOL_DEFINITIONS;
  const resolveSession = options.resolveSession ?? resolveMcpSession;
  const now = options.now ?? (() => new Date());
  const byName = indexTools(tools);

  return async function dispatch(input: {
    name: string;
    arguments: unknown;
    token: McpBearerToken;
    request: Request;
  }): Promise<McpDispatchResult> {
    let session: McpSession | McpSessionError;
    try {
      session = await resolveSession(input.token);
    } catch (error) {
      captureError(error, { scope: "mcp.dispatch.session" });
      return failure(
        "internal_error",
        "The connector authorization could not be verified.",
        now
      );
    }
    if (isMcpSessionError(session)) {
      return failure(
        "unauthorized",
        "This connector is not authorized for an active organization.",
        now,
        { reason: session.code }
      );
    }

    const tool = byName.get(input.name);
    if (!tool) {
      return failure("unknown_tool", "Unknown MCP tool.", now);
    }

    if (!roleAllowed(session.role, tool.minRole)) {
      return failure(
        "forbidden",
        "Your organization role cannot use this tool.",
        now
      );
    }

    const capabilityRefusal = mutationCapabilityRefusal(tool, session, now);
    if (capabilityRefusal) return capabilityRefusal;

    const parsed = await tool.inputSchema.safeParseAsync(input.arguments);
    if (!parsed.success) {
      return failure("invalid_input", "Tool input is invalid.", now, {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      });
    }

    return executeAuthorizedTool(
      tool,
      parsed.data,
      {
        session,
        request: input.request,
      },
      now
    );
  };
}

export interface RegisterMcpToolsOptions {
  server: McpServer;
  session: McpSession;
  request: Request;
  tools?: readonly McpToolDefinition[];
  now?: () => Date;
}

function asCallToolResult(result: McpDispatchResult): CallToolResult {
  const isError = "ok" in result && result.ok === false;
  return {
    content: [{ type: "text", text: JSON.stringify(result) }],
    structuredContent: isError ? { ...result } : result,
    ...(isError ? { isError: true } : {}),
  };
}

/**
 * Register only tools the already-resolved live session may use. This is the
 * SDK boundary: authorization happens before the SDK can validate arguments,
 * and its parsed value is executed directly so Zod transforms run exactly
 * once. The route must resolve the session before constructing this server.
 *
 * ROLE and CAPABILITY are both filtered at registration time. A View-only
 * connector therefore receives a genuinely read-only MCP catalog instead of
 * discovering mutation tools it cannot call. This is not the enforcement
 * point: every registered mutation still re-checks the capability immediately
 * before `executeAuthorizedTool`, and direct dispatcher calls still return the
 * structured refusal. Catalog filtering is truthful least-privilege metadata;
 * the live dispatch/transaction checks remain the security boundary.
 */
export function registerMcpToolsForSession({
  server,
  session,
  request,
  tools = MCP_TOOL_DEFINITIONS,
  now = () => new Date(),
}: RegisterMcpToolsOptions): number {
  indexTools(tools);
  let registered = 0;

  for (const tool of tools) {
    if (!roleAllowed(session.role, tool.minRole)) continue;
    if (!capabilityAllowed(session, tool)) continue;

    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: tool.annotations,
      },
      async (parsedInput) => {
        const capabilityRefusal = mutationCapabilityRefusal(tool, session, now);
        if (capabilityRefusal) return asCallToolResult(capabilityRefusal);

        return asCallToolResult(
          await executeAuthorizedTool(
            tool,
            parsedInput as Record<string, unknown>,
            { session, request },
            now
          )
        );
      }
    );
    registered += 1;
  }

  return registered;
}

export const dispatchMcpTool = createMcpDispatcher();
