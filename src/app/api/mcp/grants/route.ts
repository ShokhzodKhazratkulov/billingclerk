import { NextResponse } from "next/server";
import { listLiveMcpGrants } from "@/lib/mcp/grants";
import { captureError } from "@/lib/observe";
import { requireSession } from "@/lib/require-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await requireSession();
  if (session instanceof NextResponse) return session;

  try {
    return NextResponse.json({ grants: await listLiveMcpGrants(session.user.id) });
  } catch (error) {
    captureError(error, { scope: "api.mcp.grants.GET" });
    return NextResponse.json({ error: "Connector grants could not be loaded." }, { status: 500 });
  }
}
