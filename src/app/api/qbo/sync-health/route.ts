/**
 * GET /api/qbo/sync-health — the QBO push error / dead-letter surface for the
 * Settings QuickBooks card (P2-4). Lists Financials (invoice) and Settlement
 * (bill) rows whose last push failed (qboStatus:"Error"), each flagged
 * `deadLettered` once it has hit QBO_MAX_ATTEMPTS consecutive failures (so it no
 * longer auto-retries and needs a manual retry). Counts summarize the backlog.
 *
 * Auth: owner/admin only (requireRole) — the SAME gate as /api/qbo/status, its
 * sibling on the same settings tab. Nothing secret is returned (row ids, load /
 * driver display names, error text, timestamps), but it's kept at the same tier
 * so a lower-privileged member can't enumerate an org's sync backlog.
 *
 * DORMANT-SAFE: when QBO isn't configured (no app OAuth creds) it returns the
 * empty shape with configured:false — no DB scan, matching every other QBO entry
 * point's dormancy contract.
 */
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { isQboConfigured } from "@/lib/qbo/client";
import { getSyncHealth } from "@/lib/qbo/sync-health";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org;

  // Dormant gate: no QBO app creds → return the empty shape (never a DB scan).
  if (!isQboConfigured()) {
    return NextResponse.json({
      configured: false,
      invoices: [],
      bills: [],
      counts: { invoiceErrors: 0, billErrors: 0, deadLettered: 0 },
    });
  }

  try {
    const health = await getSyncHealth(org.orgId);
    return NextResponse.json({ configured: true, ...health });
  } catch (error) {
    captureError(error, { scope: "api.qbo.sync-health.GET" });
    return NextResponse.json({ error: "Failed to fetch QBO sync health" }, { status: 500 });
  }
}
