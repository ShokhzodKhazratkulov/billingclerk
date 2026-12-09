/**
 * GET /api/qbo/status — connection status for the settings QuickBooks card.
 *
 * Returns ONLY non-secret facts: whether the app has QBO configured at all
 * (env gate), whether THIS org has completed the OAuth connect (has a realmId),
 * the realmId itself (the QBO company id — used in API paths, not a secret),
 * when the connection was made (the realmId row's write time), and the last
 * successful invoice sync (MAX Financials.qboSyncedAt). Access/refresh tokens
 * are NEVER read or echoed here.
 *
 * Auth: owner/admin only (requireRole) — matching the settings tab that renders
 * this and the connect/disconnect actions. Nothing secret is returned (realmId
 * is the non-secret company id, timestamps are non-secret), but the endpoint is
 * kept at the same gate as its only UI surface so a lower-privileged member
 * can't curl an org's realmId directly.
 */
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { isQboConfigured, QBO_KEYS } from "@/lib/qbo/client";
import { getOrgConfigRow } from "@/lib/org-config";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;

  try {
    // The realmId row IS the "connected" signal (mirrors isOrgConnected) and its
    // updatedAt IS the connected-at stamp. One read covers both.
    const realmRow = await getOrgConfigRow(org.orgId, QBO_KEYS.realmId);

    // Freshness: newest successful invoice sync (same aggregate as /status/ops).
    const lastQbo = await withOrg(org.orgId, (tx) =>
      tx.financials.aggregate({
        where: { orgId: org.orgId },
        _max: { qboSyncedAt: true },
      })
    );

    return NextResponse.json({
      configured: isQboConfigured(),
      connected: Boolean(realmRow),
      realmId: realmRow?.value ?? null,
      connectedAt: realmRow?.updatedAt ?? null,
      lastSyncAt: lastQbo._max.qboSyncedAt ?? null,
    });
  } catch (error) {
    captureError(error, { scope: "api.qbo.status.GET" });
    return NextResponse.json({ error: "Failed to fetch QBO status" }, { status: 500 });
  }
}
