import { oAuthProtectedResourceMetadata } from "better-auth/plugins";
import { auth } from "@/lib/auth";
import { publicMcpProtectedResourceMetadata } from "@/lib/mcp/oauth-contract";
import { captureError } from "@/lib/observe";

const metadata = oAuthProtectedResourceMetadata(auth);

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (process.env.MCP_ENABLED !== "true") {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  try {
    const response = await metadata(request);
    const body = publicMcpProtectedResourceMetadata(await response.json());
    return Response.json(body, {
      status: response.status,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    captureError(error, { scope: "mcp.oauth.discovery.protected-resource" });
    return Response.json({ error: "OAuth metadata unavailable" }, { status: 500 });
  }
}
