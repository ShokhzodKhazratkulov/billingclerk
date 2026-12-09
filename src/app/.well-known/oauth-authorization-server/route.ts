import { oAuthDiscoveryMetadata } from "better-auth/plugins";
import { auth } from "@/lib/auth";
import { publicMcpAuthorizationServerMetadata } from "@/lib/mcp/oauth-contract";
import { captureError } from "@/lib/observe";

const discovery = oAuthDiscoveryMetadata(auth);

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (process.env.MCP_ENABLED !== "true") {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  try {
    const response = await discovery(request);
    const metadata = publicMcpAuthorizationServerMetadata(await response.json());
    return Response.json(metadata, {
      status: response.status,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    captureError(error, { scope: "mcp.oauth.discovery.authorization-server" });
    return Response.json({ error: "OAuth metadata unavailable" }, { status: 500 });
  }
}
