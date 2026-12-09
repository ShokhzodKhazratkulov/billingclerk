import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireMobileContext } from "@/lib/mobile/context";
import { mobileCapabilitiesForRole } from "@/lib/mobile/capabilities";
import {
  mobileCodReportSchema,
  readCodPrompt,
  reportCodCollection,
  type CodReportResult,
} from "@/lib/mobile/cod-server";
import { captureError } from "@/lib/observe";
import { TripOperationsDisabledError } from "@/lib/trips/settings";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Who may file a COD field report: the assigned driver, or an office actor
 *  recording a phoned-in number. Enforced again inside the server module. */
function canReport(capabilities: readonly string[]): boolean {
  return capabilities.includes("cod.report") || capabilities.includes("money.manage");
}

function failureResponse(result: Exclude<CodReportResult, { ok: true }>) {
  switch (result.reason) {
    case "amount_unknown":
      return NextResponse.json({ error: "The office must confirm the collection amount.", reason: result.reason }, { status: 409 });
    case "due_changed":
      return NextResponse.json({ error: "Collection instructions changed. Refresh and review the amount.", reason: result.reason, dueCents: result.dueCents }, { status: 409 });
    case "outcome_mismatch":
      return NextResponse.json({ error: result.message, reason: result.reason }, { status: 422 });
    case "not_found":
      return NextResponse.json({ error: "Load not found" }, { status: 404 });
    case "not_cod":
      return NextResponse.json(
        { error: "This load has no driver collection obligation." },
        { status: 409 }
      );
    case "not_assigned":
      return NextResponse.json(
        { error: "You are not the assigned driver on this load." },
        { status: 403 }
      );
    case "exceeds_ceiling":
      return NextResponse.json(
        {
          error:
            "You cannot report more cash than the customer paid for this load.",
          ceilingCents: result.ceilingCents,
        },
        { status: 422 }
      );
    case "detail_required":
      return NextResponse.json(
        { error: "Describe the outcome — “Other” on its own says nothing." },
        { status: 422 }
      );
    case "scope_conflict":
      return NextResponse.json(
        {
          error: "This collection report no longer matches the current pickup or delivery.",
          reason: "cod_scope_conflict",
        },
        { status: 409 }
      );
    case "idempotency_collision":
      return NextResponse.json(
        { error: "This request ID was already used for a different report." },
        { status: 409 }
      );
  }
}

/** What the driver needs before reporting: COD status, the cash ceiling, and
 *  any report already on file. */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ loadId: string }> }
) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;

  const capabilities = mobileCapabilitiesForRole(actor.role);
  if (!canReport(capabilities) && !capabilities.includes("money.view")) {
    return NextResponse.json(
      { error: "You do not have access to COD reporting." },
      { status: 403 }
    );
  }
  const { loadId } = await params;

  try {
    const result = await withOrg(actor.orgId, (tx) =>
      readCodPrompt(actor, loadId, { canReport: canReport(capabilities) }, tx)
    );
    if (result.status === "not_found") {
      return NextResponse.json({ error: "Load not found" }, { status: 404 });
    }
    return NextResponse.json({ prompt: result.prompt });
  } catch (error) {
    captureError(error, {
      scope: "api.mobile.finance.codReport.GET",
      extra: { orgId: actor.orgId, loadId },
    });
    return NextResponse.json({ error: "Failed to load COD detail" }, { status: 500 });
  }
}

/**
 * File or amend the COD field report.
 *
 * This records EVIDENCE for the office's settlement review. It does not edit a
 * settlement line, change a payable, or move money — that stays on web, under
 * the Draft row lock and version check.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ loadId: string }> }
) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;

  if (!canReport(mobileCapabilitiesForRole(actor.role))) {
    return NextResponse.json(
      { error: "You do not have permission to report COD collection." },
      { status: 403 }
    );
  }

  const parsed = mobileCodReportSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid COD report" },
      { status: 400 }
    );
  }
  const { loadId } = await params;

  try {
    const result = await withOrg(actor.orgId, (tx) =>
      reportCodCollection(
        actor,
        loadId,
        parsed.data,
        {
          ip: clientIp(request),
          userAgent: request.headers.get("user-agent") ?? undefined,
        },
        tx
      )
    );
    return result.ok ? NextResponse.json(result) : failureResponse(result);
  } catch (error) {
    // A disabled Trip feature is a TERMINAL refusal, not a server fault. Left
    // unmapped it fell through to 500, and the phone's outbox treats >= 500 as
    // retryable — so one queued Trip-scoped report would retry forever, each
    // attempt paying for a Sentry event. Mirrors the inspections route.
    if (error instanceof TripOperationsDisabledError) {
      return NextResponse.json(
        { error: error.message, reason: "trip_operations_disabled" },
        { status: 403 }
      );
    }
    captureError(error, {
      scope: "api.mobile.finance.codReport.POST",
      extra: { orgId: actor.orgId, loadId },
    });
    return NextResponse.json({ error: "Failed to record COD report" }, { status: 500 });
  }
}
