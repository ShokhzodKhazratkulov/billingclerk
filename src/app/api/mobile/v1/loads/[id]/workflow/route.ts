import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireMobileContext } from "@/lib/mobile/context";
import {
  executeMobileWorkflowCommand,
  mobileWorkflowCommandSchema,
  type WorkflowCommandResult,
} from "@/lib/mobile/workflow-server";
import { captureError } from "@/lib/observe";
import { withOrg } from "@/lib/with-org";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Every refusal names itself.
 *
 * `error` stays exactly as it was — installed clients read only that key
 * (`apps/mobile/src/lib/api.ts:97-105` throws away the rest of the parsed body),
 * so adding `reason` is structurally invisible to every binary in the field.
 *
 * The driver's outbox needs it because a refusal that CAN clear and one that
 * never will arrive on the same status code. 409 carries both
 * `inspection_missing` (clears the moment the other vehicle is signed) and
 * `idempotency_collision` (the outbox replays one durable requestId, so it
 * collides identically forever). Without this key the client can only classify
 * by status, and classifying by status means choosing which of those two to get
 * wrong. See `apps/mobile/src/inspection/sync-contract.ts`.
 *
 * `reason` — not `code` — because it matches this route's own discriminant and
 * the `/api/mobile/v1` precedent in `finance/loads/[loadId]/mark-paid/route.ts`.
 * `/api/inspect/damage` emits `code`; the client reads `reason ?? code` rather
 * than forking a third vocabulary.
 */
function refusal(
  reason: Exclude<WorkflowCommandResult, { ok: true }>["reason"],
  status: number,
  body: Record<string, unknown>
) {
  return NextResponse.json({ ...body, reason }, { status });
}

function failureResponse(result: Exclude<WorkflowCommandResult, { ok: true }>) {
  switch (result.reason) {
    case "pti_required":
      return refusal(result.reason, 409, { error: result.pti.message ?? "Complete the required rig inspection.", pti: result.pti });
    case "update_required":
      return refusal(result.reason, 409, { error: "Update Haulspan to use this load’s inspection and collection workflow." });
    case "not_found":
      return refusal(result.reason, 404, { error: "Load not found" });
    case "trip_owned":
      return refusal(result.reason, 409, {
        error: `This load is being executed as part of Trip ${result.tripNumber}. Open the Trip workflow instead.`,
        tripId: result.tripId,
        tripNumber: result.tripNumber,
      });
    case "idempotency_collision":
      return refusal(result.reason, 409, {
        error: "This request ID was already used for another command.",
      });
    case "assignment_changed":
      return refusal(result.reason, 409, {
        error: "This load’s driver assignment changed. Refresh before continuing.",
      });
    case "invalid_state":
      return refusal(result.reason, 409, {
        error: `Complete the ${result.expected} step before continuing.`,
        actualState: result.actual,
        expectedState: result.expected,
      });
    case "vehicle_selection_required":
      return refusal(result.reason, 409, {
        error: "Select which vehicle VIN you are validating.",
      });
    case "vin_missing":
      return refusal(result.reason, 422, {
        error: "A complete 17-character VIN is required on both the load and scan.",
      });
    case "vin_mismatch":
      return refusal(result.reason, 422, {
        error: "The scanned VIN does not match the assigned vehicle.",
      });
    case "inspection_missing":
      return refusal(result.reason, 409, {
        error: "Complete the vehicle inspection before continuing.",
      });
    case "inspection_unsigned":
      return refusal(result.reason, 409, {
        error: `${result.phase} inspection signatures are required.`,
      });
    case "insufficient_evidence":
      return refusal(result.reason, 422, {
        error: `${result.phase} inspection is missing required evidence.`,
        missingAngles: result.missingAngles,
      });
    case "all_vehicles_waived":
      return refusal(result.reason, 409, {
        error:
          "Every vehicle on this load has been waived, so there is nothing to pick up or deliver. Dispatch has to cancel or reassign it.",
      });
    case "cod_unresolved":
      return refusal(result.reason, 409, {
        error:
          "Record the collection outcome for this stop, including if you could not collect.",
      });
    case "cod_scope_mismatch":
      return refusal(result.reason, 409, {
        error:
          "This collection report belongs to a different stop or assignment. Reopen collection from the current stop.",
      });
    case "load_status_conflict":
      return refusal(result.reason, 409, {
        error: "The load changed on another device. Refresh before continuing.",
      });
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const actor = await requireMobileContext();
  if (actor instanceof NextResponse) return actor;
  if (actor.role !== "driver" || !actor.driverId) {
    return NextResponse.json(
      { error: "Only the assigned driver can advance this workflow." },
      { status: 403 }
    );
  }

  const parsed = mobileWorkflowCommandSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid workflow command" },
      { status: 400 }
    );
  }
  const { id } = await params;

  try {
    const result = await withOrg(actor.orgId, (tx) =>
      executeMobileWorkflowCommand(
        actor,
        id,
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
    captureError(error, {
      scope: "api.mobile.loads.workflow.POST",
      extra: { orgId: actor.orgId, loadId: id, command: parsed.data.command },
    });
    return NextResponse.json(
      { error: "Failed to advance load workflow" },
      { status: 500 }
    );
  }
}
