import { NextResponse } from "next/server";
import { z } from "zod";
import {
  acceptMcpConsent,
  denyMcpConsent,
  McpConsentError,
} from "@/lib/mcp/consent";
import { captureError } from "@/lib/observe";
import { requireSession } from "@/lib/require-auth";
import { clientIp } from "@/lib/client-ip";
import { MCP_ACCESS_LEVELS } from "@/lib/mcp/capabilities";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const consentCode = z.string().min(1).max(500);
const clientId = z.string().min(1).max(500);
const bodySchema = z.discriminatedUnion("accept", [
  z.object({
    accept: z.literal(true),
    consentCode,
    clientId,
    orgId: z.string().min(1).max(200),
    accessLevel: z.enum(MCP_ACCESS_LEVELS),
    fullAccessAcknowledged: z.boolean().optional(),
  }),
  z.object({
    accept: z.literal(false),
    consentCode,
    clientId,
  }),
]);

function completedConsentResponse(body: { redirectURI: string; grantId?: string }) {
  const response = NextResponse.json(body);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Pragma", "no-cache");
  response.cookies.set("oidc_consent_prompt", "", {
    httpOnly: true,
    maxAge: 0,
    path: "/",
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
  });
  return response;
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (session instanceof NextResponse) return session;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid consent request." }, { status: 400 });
  }
  if (
    parsed.data.accept &&
    parsed.data.accessLevel === "full" &&
    parsed.data.fullAccessAcknowledged !== true
  ) {
    return NextResponse.json(
      { error: "Confirm the Full access warning before continuing." },
      { status: 400 }
    );
  }

  try {
    if (!parsed.data.accept) {
      return completedConsentResponse(
        await denyMcpConsent({
          userId: session.user.id,
          consentCode: parsed.data.consentCode,
          clientId: parsed.data.clientId,
        })
      );
    }
    const result = await acceptMcpConsent({
      userId: session.user.id,
      consentCode: parsed.data.consentCode,
      clientId: parsed.data.clientId,
      orgId: parsed.data.orgId,
      accessLevel: parsed.data.accessLevel,
      ...(parsed.data.accessLevel === "full"
        ? { fullAccessAcknowledged: true }
        : {}),
      audit: {
        route: "POST /api/mcp/grants/consent",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      },
    });
    return completedConsentResponse(result);
  } catch (error) {
    if (error instanceof McpConsentError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    captureError(error, { scope: "api.mcp.grants.consent.POST" });
    return NextResponse.json({ error: "Consent could not be saved." }, { status: 500 });
  }
}
