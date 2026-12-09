/**
 * POST /api/qbo/reset-refs  (no body)
 *
 * Clear this org's cached QBO ref pointers — the ItemRef (invoice lines), the
 * driver-pay expense AccountRef (Bill lines), and the truck Class refs. These
 * caches have NO auto-invalidation by design: if the org deletes/renames the
 * referenced QBO object, every push fails VISIBLY until the cache is cleared, then
 * the next push re-resolves a fresh ref. This endpoint IS that documented manual
 * recovery (financial-architecture-audit: "ItemRef cache has no clear path").
 *
 * Auth: owner/admin only — the same gate as the rest of the settings QuickBooks
 * card. Audits `qbo.refs_reset` (HUMAN actor, with the deleted count) inside the
 * same tx as the deleteMany. Returns { cleared: n }.
 */
import { NextResponse } from "next/server";
import { requireRole } from "@/lib/require-role";
import { resetQboRefs } from "@/lib/qbo/sync-health";
import { captureError } from "@/lib/observe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const org = await requireRole(["owner", "admin"]);
  if (org instanceof NextResponse) return org; // 401 / 403 short-circuit

  try {
    const cleared = await resetQboRefs(org.orgId, org, "POST /api/qbo/reset-refs");
    return NextResponse.json({ cleared });
  } catch (error) {
    captureError(error, { scope: "api.qbo.reset-refs.POST" });
    return NextResponse.json({ error: "Failed to reset QBO refs" }, { status: 500 });
  }
}
