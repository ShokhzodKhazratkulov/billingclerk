import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import prisma from "@/lib/db";
import {
  ACTIVE_ORG_COOKIE,
  requireSession,
} from "@/lib/require-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function privateResponse(response: NextResponse) {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

function privateJson(body: unknown, status = 200) {
  return privateResponse(NextResponse.json(body, { status }));
}

async function memberships(userId: string) {
  return prisma.userOrganization.findMany({
    where: { userId, status: "active" },
    orderBy: [{ createdAt: "asc" }, { orgId: "asc" }],
    select: {
      orgId: true,
      role: true,
      org: { select: { name: true } },
    },
  });
}

export async function GET() {
  const session = await requireSession();
  if (session instanceof NextResponse) return privateResponse(session);
  const rows = await memberships(session.user.id);
  const selected = (await cookies()).get(ACTIVE_ORG_COOKIE)?.value;
  const activeOrgId =
    rows.find((row) => row.orgId === selected)?.orgId ??
    rows[0]?.orgId ??
    null;
  return privateJson({
    activeOrgId,
    organizations: rows.map((row) => ({
      id: row.orgId,
      name: row.org.name,
      role: row.role,
    })),
  });
}

export async function POST(request: NextRequest) {
  const session = await requireSession();
  if (session instanceof NextResponse) return privateResponse(session);
  const body = await request.json().catch(() => null);
  const orgId =
    typeof body?.orgId === "string" &&
    /^[a-zA-Z0-9_-]{1,200}$/.test(body.orgId)
      ? body.orgId
      : null;
  if (!orgId) {
    return privateJson({ error: "Invalid organization" }, 400);
  }
  const membership = await prisma.userOrganization.findFirst({
    where: {
      userId: session.user.id,
      orgId,
      status: "active",
    },
    select: { orgId: true },
  });
  if (!membership) {
    return privateJson({ error: "Organization not found" }, 404);
  }
  const response = privateJson({ ok: true, activeOrgId: orgId });
  response.cookies.set(ACTIVE_ORG_COOKIE, orgId, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
  return response;
}
