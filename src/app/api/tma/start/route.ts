import { lockLoadDriverRowsTx } from "@/lib/p6/load-update-guard";
import { getPtiTransitionGate } from "@/lib/pti-policy";
import { recordPtiDirectPickup } from "@/lib/pti-operation-context";
import { readActiveTripOwner, takeLoadOwnerLock } from "@/lib/trips/ownership";
import { NextResponse, type NextRequest } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireTma, tmaAuditActor } from "@/lib/require-tma";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { logAction } from "@/lib/audit";
import { parseOr400, tmaStartSchema } from "@/lib/validation";
import { notifyOperatorDriverEvent } from "@/lib/telegram/operator-driver-event";
import {
  custodyGateLoadSelect,
  custodyGateMessage,
  loadCustodyGate,
} from "@/lib/mobile/load-custody-gate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PICKUP_EVIDENCE_MESSAGE =
  "Sign the complete pickup inspection before starting transit.";

export async function POST(request: NextRequest) {
  const ctx = await requireTma(request);
  if (ctx instanceof NextResponse) return ctx;
  try {
    const parsed = parseOr400(tmaStartSchema, await request.json());
    if (parsed instanceof NextResponse) return parsed;
    const outcome = await withOrg(ctx.orgId, async (tx) => {
      // Shared dispatch/Trip prefix: load owner → Driver → PTI settings.
      await takeLoadOwnerLock(tx, ctx.orgId, parsed.loadId);
      const assignment = await tx.load.findFirst({
        where: { id: parsed.loadId, orgId: ctx.orgId, ...(ctx.driverId ? { driverId: ctx.driverId } : {}) },
        select: { driverId: true },
      });
      if (!assignment) return { kind: "not_found" } as const;
      await lockLoadDriverRowsTx(tx, ctx.orgId, [assignment.driverId]);
      const load = await tx.load.findFirst({
        where: { id: parsed.loadId, orgId: ctx.orgId, ...(ctx.driverId ? { driverId: ctx.driverId } : {}) },
        select: {
          id: true,
          driverId: true,
          status: true,
          ...custodyGateLoadSelect,
        },
      });
      if (!load || load.driverId !== assignment.driverId) return { kind: "not_found" } as const;
      if (load.status !== "Pending") return { kind: "conflict" } as const;
      if (await readActiveTripOwner(tx, ctx.orgId, parsed.loadId)) {
        return { kind: "evidence_required", message: "Open this load from its assigned Trip." } as const;
      }
      const pti = await getPtiTransitionGate({ ...tmaAuditActor(ctx), role: ctx.role, driverId: load.driverId }, {
        phase: "beforeLoading", operation: { kind: "load", id: parsed.loadId },
      }, tx);
      if (!pti.allowed) return { kind: "evidence_required", message: pti.message ?? "Complete the required rig inspection." } as const;
      // The SAME manifest walk the native `start-transit` command runs: every
      // assigned, non-waived vehicle needs signed pickup evidence, not just
      // whichever car happened to be inspected most recently.
      const gate = loadCustodyGate("Pickup", load);
      if (gate) {
        return {
          kind: "evidence_required",
          message: custodyGateMessage(gate, PICKUP_EVIDENCE_MESSAGE),
        } as const;
      }
      const result = await tx.load.updateMany({
        where: { id: parsed.loadId, orgId: ctx.orgId, status: "Pending", ...(ctx.driverId ? { driverId: ctx.driverId } : {}) },
        data: { status: "InTransit" },
      });
      if (result.count !== 1) return { kind: "conflict" } as const;
      await recordPtiDirectPickup({ ...tmaAuditActor(ctx), role: ctx.role, driverId: load.driverId }, parsed.loadId, new Date(), tx);
      await logAction(tmaAuditActor(ctx), {
        action: "load.start",
        entityType: "Load",
        entityId: parsed.loadId,
        changes: { after: { status: "InTransit" }, via: "tma" },
        route: "POST /api/tma/start",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx);
      return { kind: "ok" } as const;
    });
    if (outcome.kind === "not_found") {
      return NextResponse.json({ error: "Load not found" }, { status: 404 });
    }
    if (outcome.kind === "conflict") {
      return NextResponse.json({ error: "This load isn't pending — it can't be started." }, { status: 409 });
    }
    if (outcome.kind === "evidence_required") {
      return NextResponse.json({ error: outcome.message }, { status: 409 });
    }
    await notifyOperatorDriverEvent(ctx.orgId, parsed.loadId, "Picked up / in transit");
    return NextResponse.json({ ok: true });
  } catch (error) {
    captureError(error, { scope: "api.tma.start.POST", extra: { orgId: ctx.orgId } });
    return NextResponse.json({ error: "Failed to start load" }, { status: 500 });
  }
}
