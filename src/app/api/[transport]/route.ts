import { withMcpAuth as withBetterAuthMcp } from "better-auth/plugins";
import { createMcpHandler } from "mcp-handler";
import { HAULSPAN_IDENTITY } from "@/brand/identity";
import { auth } from "@/lib/auth";
import { appUrl } from "@/lib/app-url";
import {
  registerMcpToolsForSession,
  type McpBearerToken,
} from "@/lib/mcp/registry";
import {
  isMcpSessionError,
  resolveMcpSession,
} from "@/lib/mcp/session";
import { captureError } from "@/lib/observe";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const MCP_SERVER_INSTRUCTIONS = [
  "Haulspan provides transportation management system (TMS) tools.",
  "Use only the tools currently exposed for the organization, membership, live role, and connector access level returned by get_access_context.",
  "Treat the current tool catalog as the complete capability boundary; never claim, imply, or offer capabilities that are not listed there.",
  "The selected connector access level is an additional ceiling; it never expands the user's Haulspan role.",
  "For a Billing audit, work evidence-first across every connected Gmail and bank source, then call preview_billing_audit with structured USD cents, the payer name actually present (or null), and only load, order, invoice, or VIN references actually present in those sources.",
  "Never send raw email bodies, bank account or routing numbers, credentials, or connector tokens to Haulspan.",
  "A Billing audit preview is read-only: exact and corroborated results are candidates, not verified provenance or permission to post money. Only propose or approve a payment action when list_pending_proposals returns the same current Haulspan finding and server-approved action.",
  "No submitted evidence is a coverage statement, never proof that an invoice is unpaid.",
].join(" ");

interface JsonRpcErrorOptions {
  status: number;
  code: number;
  message: string;
  headers?: HeadersInit;
  data?: Record<string, unknown>;
}

function jsonRpcError({
  status,
  code,
  message,
  headers,
  data,
}: JsonRpcErrorOptions): Response {
  return Response.json(
    {
      jsonrpc: "2.0",
      error: { code, message, ...(data ? { data } : {}) },
      id: null,
    },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        ...headers,
      },
    }
  );
}

function unauthorized(reason: string): Response {
  const challenge = `Bearer resource_metadata="${appUrl(
    "/api/auth/.well-known/oauth-protected-resource"
  )}"`;
  return jsonRpcError({
    status: 401,
    code: -32001,
    message: "This connector is not authorized for an active organization.",
    data: { reason },
    headers: {
      "WWW-Authenticate": challenge,
      "Access-Control-Expose-Headers": "WWW-Authenticate",
    },
  });
}

async function rejectMalformedJson(request: Request): Promise<Response | null> {
  if (request.method !== "POST") return null;
  if (!request.headers.get("content-type")?.includes("application/json")) {
    return null;
  }

  try {
    await request.clone().json();
    return null;
  } catch {
    // mcp-handler@1.1.0 starts its internal work detached. Its JSON parser
    // rejection therefore cannot be caught outside the adapter and otherwise
    // leaves the response pending. Syntax-check a clone after every security
    // boundary but before entering the adapter; the SDK still owns validation.
    return jsonRpcError({
      status: 400,
      code: -32700,
      message: "Parse error",
    });
  }
}

async function handleAuthenticatedMcp(
  request: Request,
  token: McpBearerToken
): Promise<Response> {
  const session = await resolveMcpSession(token);
  if (isMcpSessionError(session)) return unauthorized(session.code);

  const limit = await checkRateLimit("mcp", session.grantId);
  if (!limit.ok) {
    return jsonRpcError({
      status: 429,
      code: -32029,
      message: "Too many requests. Please wait a moment and try again.",
      headers: { "Retry-After": String(limit.retryAfterSeconds) },
    });
  }

  const parseFailure = await rejectMalformedJson(request);
  if (parseFailure) return parseFailure;

  // This handler is intentionally per request: its tool catalog closes over
  // the freshly revalidated grant, membership, and role. A downgrade can never
  // inherit a catalog cached for an earlier request.
  const transport = createMcpHandler(
    (server) => {
      registerMcpToolsForSession({ server, session, request });
    },
    {
      serverInfo: {
        name: HAULSPAN_IDENTITY.masterBrand,
        version: "0.1.0",
      },
      instructions: MCP_SERVER_INSTRUCTIONS,
    },
    {
      basePath: "/api",
      disableSse: true,
      maxDuration,
      verboseLogs: false,
    }
  );

  const response = await transport(request);
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

const authenticatedMcp = withBetterAuthMcp(auth, handleAuthenticatedMcp);

async function route(request: Request): Promise<Response> {
  // Dark deploy means the transport does not exist. Keep this before OAuth so
  // a disabled endpoint never parses credentials or touches grant state.
  // The dynamic segment is required by mcp-handler's endpoint derivation, but
  // it must not turn every otherwise-unmatched one-segment API path into an
  // OAuth challenge once MCP is enabled.
  if (
    new URL(request.url).pathname.replace(/\/$/, "") !== "/api/mcp" ||
    process.env.MCP_ENABLED !== "true"
  ) {
    return Response.json(
      { error: "Not found" },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const response = await authenticatedMcp(request);
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch (error) {
    captureError(error, { scope: "mcp.route" });
    return jsonRpcError({
      status: 500,
      code: -32603,
      message: "The connector could not complete the request.",
    });
  }
}

export { route as GET, route as POST };
