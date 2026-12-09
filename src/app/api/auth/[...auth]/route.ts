import { normalizedPath, preserveMcpAuthorizeErrorState, protectMcpTokenResponse } from "@/lib/mcp/oauth-response";
import { auth } from "@/lib/auth";
import prisma from "@/lib/db";
import { publicMcpProtectedResourceMetadata } from "@/lib/mcp/oauth-contract";
import {
  takeFailedMcpTokenId,
  withMcpTokenGenerationScope,
} from "@/lib/mcp/token-generation";
import { captureError } from "@/lib/observe";
import { toNextJsHandler } from "better-auth/next-js";

export const runtime = "nodejs";

const handlers = toNextJsHandler(auth);
const INTERNAL_MCP_RESOURCE_METADATA =
  "/api/auth/.well-known/oauth-protected-resource";

function blocksPublicMcpPluginInternals(request: Request): boolean {
  const pathname = normalizedPath(request);
  return (
    pathname === "/api/auth/mcp/get-session" ||
    pathname === "/api/auth/oauth2/consent" ||
    pathname === "/api/auth/.well-known/oauth-authorization-server"
  );
}

export async function GET(request: Request) {
  if (blocksPublicMcpPluginInternals(request)) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  if (normalizedPath(request) === INTERNAL_MCP_RESOURCE_METADATA) {
    if (process.env.MCP_ENABLED !== "true") {
      return Response.json({ error: "Not found" }, { status: 404 });
    }
    // withMcpAuth advertises this generated path in WWW-Authenticate. Serve the
    // same truthful, OAuth-only contract as the root RFC 9728 endpoint.
    const raw = await auth.api.getMCPProtectedResource({
      request,
      asResponse: false,
    });
    return Response.json(publicMcpProtectedResourceMetadata(raw), {
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      },
    });
  }
  const response = await withMcpTokenGenerationScope(() => handlers.GET(request));
  return preserveMcpAuthorizeErrorState(request, response);
}

async function removeUndeliveredMcpToken(): Promise<void> {
  const tokenId = takeFailedMcpTokenId();
  if (!tokenId) return;
  try {
    await prisma.oauthAccessToken.deleteMany({ where: { id: tokenId } });
  } catch (error) {
    captureError(error, {
      scope: "better-auth.mcp.token-cleanup",
      extra: { tokenId },
    });
  }
}

export async function POST(request: Request) {
  if (blocksPublicMcpPluginInternals(request)) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  return withMcpTokenGenerationScope(async () => {
    try {
      const response = await handlers.POST(request);
      if (!response.ok) await removeUndeliveredMcpToken();
      return await protectMcpTokenResponse(request, response);
    } catch (error) {
      await removeUndeliveredMcpToken();
      throw error;
    }
  });
}
