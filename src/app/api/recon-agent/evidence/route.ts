/**
 * Reconciliation evidence intake + exception-queue API.
 *
 * POST /api/recon-agent/evidence — retired. Payment evidence now enters only through
 *   the connected Gmail API, which preserves an exact message/document source. The
 *   authenticated endpoint remains as a 410 boundary so an old client cannot silently
 *   recreate untraceable manual-paste evidence.
 *
 * GET /api/recon-agent/evidence — R12's evidence exception queue (/decisions/evidence).
 *   ADMIN ONLY. Query params: status (EVIDENCE_QUEUE_STATUSES — an unknown value is a
 *   400, absent = the default "exceptions first" unified view), search (2-100 chars,
 *   sender/subject/payer/ref), dateFrom/dateTo ("YYYY-MM-DD"), cursor (an offset into
 *   the server's sorted unified list — see evidence-queue.ts), limit (1-200, default
 *   50). Returns the envelope { rows, total, nextCursor, hasMore } — `total` is the
 *   REAL filtered count (never rows.length; see evidence-queue.ts for why a UNION
 *   across PaymentEvidence + recon_needs_review cards can't be one DB-level cursor).
 *   All read/sort/filter/cap logic lives in evidence-queue.ts (a route test would not
 *   notice a wrong answer here — it lives where the logic is).
 *
 * Thin route: auth/role gate → rate-limit (POST only) → parse → call the intake/queue
 * lib → return. No business logic here.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireRole } from "@/lib/require-role";
import { captureError } from "@/lib/observe";
import { parseOr400 } from "@/lib/validation";
import { EVIDENCE_QUEUE_STATUSES, getEvidenceQueue } from "@/lib/recon-agent/evidence-queue";

export const runtime = "nodejs";

const DAY_STRING = /^\d{4}-\d{2}-\d{2}$/;

const evidenceQueueQuerySchema = z.object({
  status: z.enum(EVIDENCE_QUEUE_STATUSES).optional(),
  search: z.preprocess(
    (raw) => (typeof raw === "string" && raw.trim().length === 0 ? undefined : raw),
    z.string().trim().min(2).max(100).optional()
  ),
  dateFrom: z.string().regex(DAY_STRING, "dateFrom must be YYYY-MM-DD").optional(),
  dateTo: z.string().regex(DAY_STRING, "dateTo must be YYYY-MM-DD").optional(),
  cursor: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export async function POST(request: NextRequest) {
  // Deliberately do not read the legacy payload; even parsing it would keep the
  // retired intake contract alive and risk logging/provider exposure.
  void request;
  const org = await requireRole(["admin"]);
  if (org instanceof NextResponse) return org;
  return NextResponse.json(
    {
      error:
        "Manual payment paste is retired. Connect Gmail so every payment finding links to its source email.",
      code: "GMAIL_API_REQUIRED",
    },
    { status: 410 }
  );
}

export async function GET(request: NextRequest) {
  const org = await requireRole(["admin"]);
  if (org instanceof NextResponse) return org;

  const params = new URL(request.url).searchParams;
  const query = parseOr400(evidenceQueueQuerySchema, {
    ...Object.fromEntries([...params.entries()].filter(([, value]) => value !== "")),
  });
  if (query instanceof NextResponse) return query;

  try {
    const envelope = await getEvidenceQueue(org.orgId, query, org);
    return NextResponse.json(envelope);
  } catch (e) {
    captureError(e, { scope: "api.recon-agent.evidence.GET" });
    return NextResponse.json({ error: "Failed to fetch the evidence queue" }, { status: 500 });
  }
}
