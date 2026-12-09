/**
 * GET /api/jobs/activity — recent tenant-scoped operator Recorded activity.
 *
 * This deliberately does NOT loosen /api/audit's entity-only endpoint. Jobs gets
 * a separate org-wide read with its own role gate, bounded rolling window, and a
 * narrow projection that omits IP/user-agent/user ids.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { summarizeAuditChanges } from "@/lib/audit-summary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_DAYS = [7, 30, 90, 365] as const;
const DEFAULT_DAYS = 30;
const DEFAULT_TAKE = 100;
const MAX_TAKE = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

type ActivityDays = (typeof ALLOWED_DAYS)[number] | "all";

interface ActivityCursor {
  createdAt: Date;
  id: string;
}

function parseDays(raw: string | null): ActivityDays | NextResponse {
  if (raw == null || raw === "") return DEFAULT_DAYS;
  if (raw === "all") return "all";
  const days = Number(raw);
  if (ALLOWED_DAYS.includes(days as (typeof ALLOWED_DAYS)[number])) {
    return days as (typeof ALLOWED_DAYS)[number];
  }
  return NextResponse.json({ error: "days must be one of 7, 30, 90, 365, or all" }, { status: 400 });
}

function parseTake(raw: string | null): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TAKE;
  return Math.min(Math.floor(parsed), MAX_TAKE);
}

function encodeCursor(cursor: ActivityCursor): string {
  return Buffer.from(
    JSON.stringify([cursor.createdAt.toISOString(), cursor.id]),
    "utf8"
  ).toString("base64url");
}

function parseCursor(raw: string | null): ActivityCursor | NextResponse | null {
  if (!raw) return null;
  if (raw.length > 512) {
    return NextResponse.json({ error: "Invalid activity cursor" }, { status: 400 });
  }
  try {
    const decoded = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as unknown;
    if (
      !Array.isArray(decoded) ||
      decoded.length !== 2 ||
      typeof decoded[0] !== "string" ||
      typeof decoded[1] !== "string" ||
      !/^[A-Za-z0-9_-]{1,200}$/.test(decoded[1])
    ) {
      throw new Error("Malformed cursor");
    }
    const createdAt = new Date(decoded[0]);
    if (Number.isNaN(createdAt.getTime())) throw new Error("Invalid cursor date");
    return { createdAt, id: decoded[1] };
  } catch {
    return NextResponse.json({ error: "Invalid activity cursor" }, { status: 400 });
  }
}

export async function GET(request: NextRequest) {
  const org = await requireRole(["admin", "dispatcher", "accountant"]);
  if (org instanceof NextResponse) return org;

  const { searchParams } = new URL(request.url);
  const days = parseDays(searchParams.get("days"));
  if (days instanceof NextResponse) return days;
  const take = parseTake(searchParams.get("take"));
  const since = days === "all" ? null : new Date(Date.now() - days * DAY_MS);
  const cursor = parseCursor(searchParams.get("cursor"));
  if (cursor instanceof NextResponse) return cursor;

  try {
    const rows = await withOrg(org.orgId, (tx) =>
      tx.auditLog.findMany({
        where: {
          orgId: org.orgId,
          ...(since ? { createdAt: { gte: since } } : {}),
          ...(cursor
            ? {
                AND: [
                  {
                    OR: [
                      { createdAt: { lt: cursor.createdAt } },
                      { createdAt: cursor.createdAt, id: { lt: cursor.id } },
                    ],
                  },
                ],
              }
            : {}),
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: take + 1,
        select: {
          id: true,
          action: true,
          entityType: true,
          entityId: true,
          userEmail: true,
          role: true,
          changes: true,
          route: true,
          createdAt: true,
        },
      })
    );

    const hasMore = rows.length > take;
    const page = rows.slice(0, take);
    const last = page.at(-1);
    return NextResponse.json({
      days,
      limit: take,
      hasMore,
      nextCursor: hasMore && last
        ? encodeCursor({ createdAt: last.createdAt, id: last.id })
        : null,
      activity: page.map((row) => ({
        id: row.id,
        action: row.action,
        entityType: row.entityType,
        entityId: row.entityId,
        userEmail: row.userEmail,
        role: row.role,
        summary: summarizeAuditChanges(row.changes, { redactSensitive: true }),
        route: row.route,
        createdAt: row.createdAt,
      })),
    });
  } catch (error) {
    captureError(error, { scope: "api.jobs.activity.GET" });
    return NextResponse.json({ error: "Failed to fetch recorded activity" }, { status: 500 });
  }
}
