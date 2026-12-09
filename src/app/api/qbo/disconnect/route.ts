/**
 * POST /api/qbo/disconnect — sever this org's QuickBooks connection.
 *
 * Deletes the four QBO_KEYS OrgConfig rows (access token, refresh token,
 * realmId, expiry) for the CALLER's org. Dropping realmId flips isOrgConnected
 * → false, so the sync cron skips the org from the next tick. Already-synced
 * Financials (qboDocId / qboSyncedAt) are left INTACT — they are historical
 * facts, not connection state; a re-connect + resync is idempotent on qboDocId.
 *
 * Auth: owner/admin only (requireRole). Connect is session-only (any member can
 * initiate a bind), but disconnect is destructive — it severs an integration
 * the whole org depends on — so it matches the /api/settings write tier.
 *
 * Tenancy: orgId comes from the session, NEVER the client. deleteMany is scoped
 * by orgId inside withOrg (RLS), so a caller can only ever drop their own org's
 * tokens. No local revoke call to Intuit — dropping our tokens is the minimal
 * correct behavior; the org can re-consent any time.
 *
 * DORMANT-SAFE: works even if QBO isn't configured app-wide (there just won't be
 * any rows to delete) — a disconnect must never depend on live env creds.
 */
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";
import { logAction } from "@/lib/audit";
import { QBO_KEYS } from "@/lib/qbo/client";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org; // 401 / 403 short-circuit

  try {
    // Delete + audit inside ONE withOrg tx: logAction requires the tx (it sets
    // the RLS GUC). logAction is fail-open (it swallows its own errors so an
    // audit hiccup never blocks the disconnect), so this pairs the two writes in
    // one tx but does NOT make the audit a hard precondition of the delete — the
    // disconnect is the load-bearing action; the audit row is best-effort.
    const removed = await withOrg(org.orgId, async (tx) => {
      const result = await tx.orgConfig.deleteMany({
        where: { orgId: org.orgId, key: { in: Object.values(QBO_KEYS) } },
      });
      await logAction(
        org,
        {
          action: "qbo.disconnect",
          entityType: "OrgConfig",
          route: "/api/qbo/disconnect",
          changes: { after: { keysRemoved: result.count } },
        },
        tx
      );
      return result.count;
    });

    return NextResponse.json({ ok: true, removed });
  } catch (error) {
    captureError(error, { scope: "api.qbo.disconnect.POST", extra: { orgId: org.orgId } });
    return NextResponse.json({ error: "Failed to disconnect QuickBooks" }, { status: 500 });
  }
}
