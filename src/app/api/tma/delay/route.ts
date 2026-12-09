import { NextResponse, type NextRequest } from "next/server";
import { clientIp } from "@/lib/client-ip";
import { requireRole } from "@/lib/require-role";
import { requireTma, tmaAuditActor } from "@/lib/require-tma";
import { withOrg } from "@/lib/with-org";
import { parseOr400, loadDelaySchema } from "@/lib/validation";
import { logAction } from "@/lib/audit";
import { captureError } from "@/lib/observe";
import { notifyOperatorDriverEvent } from "@/lib/telegram/operator-driver-event";

type DelayActor = {
  orgId: string;
  role: string;
  userId: string;
  email: string;
  driverId: string | null;
  via: "tma" | "web";
};

async function authenticate(request: NextRequest): Promise<DelayActor | NextResponse> {
  if (request.headers.has("x-telegram-init-data")) {
    const ctx = await requireTma(request);
    if (ctx instanceof NextResponse) return ctx;
    return { ...tmaAuditActor(ctx), driverId: ctx.driverId, via: "tma" };
  }
  const org = await requireRole(["admin", "dispatcher"]);
  if (org instanceof NextResponse) return org;
  return { ...org, driverId: null, via: "web" };
}

export async function PATCH(request: NextRequest) {
  const actor = await authenticate(request);
  if (actor instanceof NextResponse) return actor;
  try {
    const body = parseOr400(loadDelaySchema, await request.json());
    if (body instanceof NextResponse) return body;
    const delayedAt = body.reason ? new Date() : null;
    const outcome = await withOrg(actor.orgId, async (tx) => {
      const load = await tx.load.findFirst({
        where: { id: body.loadId, orgId: actor.orgId, ...(actor.driverId ? { driverId: actor.driverId } : {}) },
        select: { id: true, status: true, delayReason: true, delayedAt: true },
      });
      if (!load) return { kind: "not_found" as const };
      /*
       * REPLAY ABSORPTION. This route had no idempotency of any kind: no
       * requestId, no ledger, no lock. `delayedAt` was recomputed as `new Date()`
       * on every call, so a retry from forty minutes ago re-stamped the delay as
       * happening NOW; `logAction` appended a duplicate audit row; and for a TMA
       * actor `notifyOperatorDriverEvent` fired a duplicate Telegram message to
       * the operator — outside the transaction, after commit, so it fired even
       * for a retry of a request whose response was merely lost.
       *
       * That was tolerable while the only caller was a foreground PATCH. It is
       * not, now that a durable outbox re-sends exactly the requests whose
       * responses went missing.
       *
       * Absorbed BY VALUE rather than by key, deliberately. A `requestId` column
       * would mean a migration on `Load`, and this needs none: the same reason
       * applied twice IS one delay, and the honest answer to "re-report the
       * traffic you already reported" is the timestamp of when it started, not
       * of when the radio came back. The cost is that a genuine second delay
       * carrying an identical reason does not refresh `delayedAt` — a small,
       * explicable loss next to a delay clock that walks forward on its own.
       *
       * The clear path is covered by the same rule: clearing an already-clear
       * delay changes nothing and must not notify anyone a second time.
       */
      const unchanged = body.reason
        ? load.delayReason === body.reason && load.delayedAt !== null
        : load.delayReason === null && load.delayedAt === null;
      if (unchanged) {
        return {
          kind: "replayed" as const,
          delayReason: load.delayReason,
          delayedAt: load.delayedAt,
        };
      }
      if (body.reason && !["Pending", "InTransit"].includes(load.status)) return { kind: "conflict" as const };
      const result = await tx.load.updateMany({
        where: {
          id: body.loadId,
          orgId: actor.orgId,
          ...(actor.driverId ? { driverId: actor.driverId } : {}),
          ...(body.reason ? { status: { in: ["Pending", "InTransit"] } } : {}),
        },
        data: { delayReason: body.reason, delayedAt },
      });
      if (result.count !== 1) return { kind: body.reason ? "conflict" as const : "not_found" as const };
      await logAction(actor, {
        action: body.reason ? "load.delay.set" : "load.delay.clear",
        entityType: "Load",
        entityId: body.loadId,
        changes: {
          before: { delayReason: load.delayReason, delayedAt: load.delayedAt },
          after: { delayReason: body.reason, delayedAt }, via: actor.via,
        },
        route: "PATCH /api/tma/delay",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx);
      return { kind: "ok" as const, delayReason: body.reason, delayedAt };
    });
    if (outcome.kind === "not_found") return NextResponse.json({ error: "Load not found" }, { status: 404 });
    if (outcome.kind === "conflict") return NextResponse.json({ error: "Only active loads can be delayed" }, { status: 409 });
    // A replay answers with the RECORDED result and notifies nobody. `replayed`
    // is additive, so an installed client that reads only `delayReason` and
    // `delayedAt` is unaffected.
    if (outcome.kind === "replayed") {
      return NextResponse.json({
        delayReason: outcome.delayReason,
        delayedAt: outcome.delayedAt,
        replayed: true,
      });
    }
    if (actor.via === "tma") {
      await notifyOperatorDriverEvent(
        actor.orgId,
        body.loadId,
        body.reason ? "Delay reported" : "Delay cleared",
        body.reason ?? undefined
      );
    }
    return NextResponse.json({ delayReason: outcome.delayReason, delayedAt: outcome.delayedAt });
  } catch (error) {
    captureError(error, { scope: "api.tma.delay.PATCH", extra: { orgId: actor.orgId } });
    return NextResponse.json({ error: "Failed to update delay" }, { status: 500 });
  }
}
