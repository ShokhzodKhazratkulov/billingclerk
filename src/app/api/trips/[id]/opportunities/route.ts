import { NextRequest, NextResponse } from "next/server";
import { captureError } from "@/lib/observe";
import { checkRateLimit, rateLimitedResponse } from "@/lib/rate-limit";
import { requireRole } from "@/lib/require-role";
import {
  calculateTripOpportunityEvaluation,
  prepareTripOpportunityEvaluation,
} from "@/lib/trips/opportunity-server";
import { readTripOpportunitySourceTx } from "@/lib/trips/opportunity-source-server";
import { TripRoutePlanError } from "@/lib/trips/route-plan-server";
import { tripRouteErrorResponse } from "@/lib/trips/route-api-server";
import { withOrg } from "@/lib/with-org";

type Context = { params: Promise<{ id: string }> };
const PRIVATE_NO_STORE = "private, no-store";

function privateResponse(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", PRIVATE_NO_STORE);
  return response;
}

function json(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": PRIVATE_NO_STORE },
  });
}

function expectedVersion(request: NextRequest): number | null {
  const raw = request.nextUrl.searchParams.get("version");
  if (raw == null || !/^\d+$/.test(raw)) return null;
  const version = Number(raw);
  return Number.isSafeInteger(version) ? version : null;
}

function expectedFingerprint(request: NextRequest): string | null | undefined {
  const raw = request.nextUrl.searchParams.get("fingerprint");
  if (raw == null) return undefined;
  return /^[a-f0-9]{64}$/.test(raw) ? raw : null;
}

async function consumeBudget(
  orgId: string,
  userId: string,
  cost: number
): Promise<NextResponse | null> {
  for (const key of [orgId, `${orgId}:${userId}`]) {
    const limited = await checkRateLimit("tripRoute", key, cost);
    if (!limited.ok) return privateResponse(rateLimitedResponse(limited));
  }
  return null;
}

function staleResponse(): NextResponse {
  return json({
    error: "The Trip or available Haulspan loads changed while suggestions were loading. Refresh the current plan.",
    code: "TRIP_OPPORTUNITIES_STALE",
  }, 409);
}

export async function GET(request: NextRequest, { params }: Context) {
  const actor = await requireRole(["admin", "dispatcher"]);
  if (actor instanceof NextResponse) return privateResponse(actor);
  const version = expectedVersion(request);
  if (version == null) {
    return json({
      error: "A valid Trip version is required.",
      code: "TRIP_OPPORTUNITIES_VERSION_REQUIRED",
    }, 400);
  }
  const fingerprint = expectedFingerprint(request);
  if (fingerprint === null) {
    return json({
      error: "Fingerprint must be a lowercase SHA-256 value.",
      code: "TRIP_OPPORTUNITIES_FINGERPRINT_INVALID",
    }, 400);
  }
  const initialBudget = await consumeBudget(actor.orgId, actor.userId, 1);
  if (initialBudget) return initialBudget;

  try {
    const { id } = await params;
    const source = await withOrg(
      actor.orgId,
      (tx) => readTripOpportunitySourceTx(tx, actor.orgId, id, version),
      { isolationLevel: "RepeatableRead" }
    );
    if (!source) return json({ error: "Trip not found" }, 404);
    if (fingerprint !== undefined && fingerprint !== source.sourceFingerprint) {
      return staleResponse();
    }
    const prepared = prepareTripOpportunityEvaluation(source);
    if ("status" in prepared) return json(prepared);
    const additionalCost = Math.max(0, prepared.providerRequestCount - 1);
    if (additionalCost > 0) {
      const providerBudget = await consumeBudget(
        actor.orgId,
        actor.userId,
        additionalCost
      );
      if (providerBudget) return providerBudget;
    }
    const result = await calculateTripOpportunityEvaluation(
      prepared,
      fetch,
      request.signal
    );
    const current = await withOrg(
      actor.orgId,
      (tx) => readTripOpportunitySourceTx(tx, actor.orgId, id, version),
      { isolationLevel: "RepeatableRead" }
    );
    if (!current) return json({ error: "Trip not found" }, 404);
    if (current.sourceFingerprint !== source.sourceFingerprint) return staleResponse();
    return json(result);
  } catch (error) {
    if (error instanceof TripRoutePlanError) {
      const response = tripRouteErrorResponse(error);
      if (error.code === "trip_route_stale") return staleResponse();
      return privateResponse(response);
    }
    captureError(error, { scope: "api.trips.opportunities.GET" });
    return json({ error: "Failed to compare available Haulspan loads" }, 500);
  }
}
