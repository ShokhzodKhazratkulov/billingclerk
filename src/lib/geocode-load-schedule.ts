/**
 * Post-commit lane resolution for a Load — the db-touching half of
 * geocode-load.ts (which stays a pure, zero-db Nominatim wrapper; see its
 * header). Mirrors lib/mileage/resolve.ts's own split and its
 * after()/floating-promise shape.
 *
 * WHY NOT INLINE IN THE WRITE TRANSACTION: coordinate resolution can make up
 * to two sequential third-party HTTP calls. Doing that inside withOrg's
 * interactive transaction would hold a pooled connection open for a
 * multi-second round trip against a keyless, no-SLA provider (the pool caps
 * at 10) — so this runs AFTER commit, same rule fetchLaneMiles/backfillLoadMiles
 * already follow for the identical reason.
 *
 * ORDERING (adversarial review F3): the miles backfill and the geocode used
 * to be two independent after() callbacks — Next's after-queue runs them
 * CONCURRENTLY (p-queue, no concurrency cap), so one load create could fire
 * up to four unpaced Nominatim requests. scheduleLoadLaneResolution chains
 * them: miles first (which populates the LaneDistance pair cache), then the
 * geocode, which reads that cache and usually spends ZERO extra provider
 * calls.
 *
 * OBSERVABILITY: failures are captured via captureError — a silent swallow
 * would make a persistent Nominatim outage indistinguishable from "no loads
 * needed geocoding today". The Load write itself is never blocked or failed
 * by any of this.
 */
import { after } from "next/server";
import db from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { captureError } from "@/lib/observe";
import { geocodeLoadEndpoints, type LoadEndpointOutcome } from "@/lib/geocode-load";
import { normalizePlaceKey } from "@/lib/mileage";
import { backfillLoadMiles } from "@/lib/mileage/resolve";

/**
 * Look for the lane pair in LaneDistance (deliberately NOT org-scoped — see
 * its schema comment) and turn a hit into two resolved outcomes. The mileage
 * path geocodes both endpoints when it prices a lane and caches the
 * coordinates forever, so for any lane that has ever been priced this is a
 * free, provider-silent answer.
 */
async function laneCacheOutcomes(
  originText: string | null | undefined,
  destText: string | null | undefined
): Promise<{ origin: LoadEndpointOutcome; dest: LoadEndpointOutcome } | null> {
  const originKey = normalizePlaceKey(originText);
  const destinationKey = normalizePlaceKey(destText);
  if (!originKey || !destinationKey || originKey === destinationKey) return null;
  try {
    const cached = await db.laneDistance.findUnique({
      where: { originKey_destinationKey: { originKey, destinationKey } },
      select: { originLat: true, originLng: true, destLat: true, destLng: true },
    });
    if (!cached) return null;
    return {
      origin: { status: "resolved", lat: cached.originLat, lng: cached.originLng },
      dest: { status: "resolved", lat: cached.destLat, lng: cached.destLng },
    };
  } catch {
    // Cache read failure must not stop resolution; fall through to geocoding.
    return null;
  }
}

/**
 * Re-geocode one load from its CURRENTLY PERSISTED origin/destination text
 * (never from a caller-passed snapshot) and write the result. City columns
 * take precedence over street addresses (geocode-load.ts explains why — the
 * geocoder is city-shaped and a trailing ZIP defeats it).
 *
 * WRITE DISCIPLINE per endpoint outcome: resolved → write the point;
 * refused → write null (authoritative: clears a stale pin after a text
 * change); failed → OMIT the columns entirely, never letting a transient
 * provider error erase a previously-good coordinate. Guards against a race
 * with a concurrent edit by writing only while the row's address fields
 * still match what was just resolved; a concurrent text change schedules its
 * OWN job, and that job (not this now-stale one) is the one that should win.
 */
export async function backfillLoadGeocode(orgId: string, loadId: string): Promise<void> {
  try {
    const load = await withOrg(orgId, (tx) =>
      tx.load.findFirst({
        where: { id: loadId, orgId },
        select: { origin: true, destination: true, originAddress: true, destinationAddress: true },
      })
    );
    if (!load) return;

    const originText = load.origin || load.originAddress;
    const destText = load.destination || load.destinationAddress;

    // Outside any transaction: the fallback path can take seconds and hits
    // the network. Lane cache first — provider-silent when the lane was ever
    // priced by the mileage path (which scheduleLoadLaneResolution runs
    // immediately before this).
    const outcomes =
      (await laneCacheOutcomes(originText, destText)) ??
      (await geocodeLoadEndpoints(originText, destText));

    const data: Record<string, number | null> = {};
    if (outcomes.origin.status !== "failed") {
      data.originLat = outcomes.origin.status === "resolved" ? outcomes.origin.lat : null;
      data.originLng = outcomes.origin.status === "resolved" ? outcomes.origin.lng : null;
    }
    if (outcomes.dest.status !== "failed") {
      data.destLat = outcomes.dest.status === "resolved" ? outcomes.dest.lat : null;
      data.destLng = outcomes.dest.status === "resolved" ? outcomes.dest.lng : null;
    }
    // Both endpoints failed transport — nothing authoritative to say.
    if (Object.keys(data).length === 0) return;

    await withOrg(orgId, (tx) =>
      tx.load.updateMany({
        where: {
          id: loadId,
          orgId,
          origin: load.origin,
          destination: load.destination,
          originAddress: load.originAddress,
          destinationAddress: load.destinationAddress,
        },
        data,
      })
    );
  } catch (error) {
    captureError(error, { scope: "geocode.load.backfill", extra: { orgId, loadId } });
  }
}

/**
 * Schedule the SERIALIZED lane-resolution chain (miles backfill, then
 * geocode) to run AFTER the response is sent — same
 * after()-with-floating-promise-fallback shape as
 * lib/mileage/resolve.ts#scheduleLoadMilesBackfill (see its comment for why a
 * bare floating promise alone is not reliable on a frozen Vercel instance).
 * backfillLoadMiles no-ops when distanceMiles is already set, so callers
 * schedule this unconditionally; both halves swallow their own errors.
 */
export function scheduleLoadLaneResolution(orgId: string, loadId: string): void {
  const run = async () => {
    await backfillLoadMiles(orgId, loadId);
    await backfillLoadGeocode(orgId, loadId);
  };
  try {
    after(run);
  } catch {
    void run();
  }
}
