import { after } from "next/server";
import db from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { fetchLaneMiles, isGeocodableLane, normalizePlaceKey } from "./index";

/**
 * Cache-aware lane mileage. Reads LaneDistance first; only calls the provider
 * on a miss, then persists the result so the lane is free forever after.
 *
 * Returns null whenever miles cannot be determined — unusable place strings, a
 * provider failure, or an unroutable pair. Callers MUST treat null as "no miles
 * known" and continue; this never throws and never blocks a load write.
 *
 * Uses the bare `db` client deliberately: LaneDistance is NOT org-scoped (it has
 * no orgId and no RLS policy — geography is shared, see the model comment), so
 * it needs no GUC and must not be dragged inside a withOrg transaction. Load
 * reads/writes, which ARE org-scoped, live in backfillLoadMiles below.
 */
export async function resolveLaneMiles(
  origin: string | null | undefined,
  destination: string | null | undefined
): Promise<number | null> {
  const originKey = normalizePlaceKey(origin);
  const destinationKey = normalizePlaceKey(destination);
  if (!originKey || !destinationKey) return null;
  // A load whose origin and destination normalize identically has no lane to
  // price (bad data, or a local move) — don't spend a provider call on it.
  if (originKey === destinationKey) return null;
  // Refuse to guess a bare city: a wrong-state match yields plausible-looking
  // miles that would be cached forever AND fed into per-mile driver deductions.
  // No miles beats wrong miles here.
  if (!isGeocodableLane(originKey, destinationKey)) return null;

  try {
    const cached = await db.laneDistance.findUnique({
      where: { originKey_destinationKey: { originKey, destinationKey } },
      select: { miles: true },
    });
    if (cached) return cached.miles;
  } catch {
    // A cache read failure must not stop us from answering; fall through.
  }

  const result = await fetchLaneMiles(origin!, destination!);
  if (!result) return null;

  try {
    // upsert, not create: two loads on the same fresh lane can race here, and
    // the unique constraint would make the loser throw.
    await db.laneDistance.upsert({
      where: { originKey_destinationKey: { originKey, destinationKey } },
      create: {
        originKey,
        destinationKey,
        miles: result.miles,
        provider: result.provider,
        originLat: result.originLat,
        originLng: result.originLng,
        destLat: result.destLat,
        destLng: result.destLng,
      },
      update: {},
    });
  } catch {
    // Losing the cache write is survivable — we still have the number.
  }

  return result.miles;
}

/**
 * Fill in miles for a load that has none, AFTER it has been created.
 *
 * MUST be called with the owning orgId: Load is an RLS tenant table and its
 * policy keys on the `app.current_org` GUC, which only withOrg sets. A bare
 * `db.load` query here would see ZERO rows under the prod rls_app role and this
 * would be a permanent silent no-op ("no GUC → 0 rows", see with-org.ts).
 *
 * The provider call is made OUTSIDE the transaction on purpose — a multi-second
 * third-party HTTP round trip must never hold a pooled connection open (withOrg
 * runs an interactive transaction and the pool is max:10).
 *
 * Called post-commit and intentionally not awaited by the create path: a load
 * write must never block on a third-party call, and a provider outage must never
 * fail an ingest. Writes only when distanceMiles is still null, so a human edit
 * or a stated rate-con number that landed in the meantime always wins.
 */
/**
 * Schedule backfillLoadMiles to run AFTER the response is sent.
 *
 * A bare `void backfillLoadMiles(...)` is NOT enough on Vercel: the instance is
 * frozen the moment the response returns, so a floating promise doing two DB
 * round trips and three third-party HTTP calls would usually never finish — and
 * because every layer of this feature is fail-soft, the silence would look
 * exactly like "this lane has no miles". `after()` registers the work with the
 * platform (waitUntil) so it actually completes.
 *
 * after() throws outside a request/prerender scope, so callers reachable from a
 * non-request context (cron, worker, scripts) fall back to the floating promise
 * rather than crashing the caller.
 */
export function scheduleLoadMilesBackfill(orgId: string, loadId: string): void {
  try {
    after(() => backfillLoadMiles(orgId, loadId));
  } catch {
    void backfillLoadMiles(orgId, loadId);
  }
}

export async function backfillLoadMiles(
  orgId: string,
  loadId: string
): Promise<number | null> {
  try {
    const load = await withOrg(orgId, (tx) =>
      tx.load.findFirst({
        where: { id: loadId, orgId },
        select: { origin: true, destination: true, distanceMiles: true },
      })
    );
    if (!load || load.distanceMiles != null) return null;

    // Outside any transaction: this can take seconds and hit the network.
    const miles = await resolveLaneMiles(load.origin, load.destination);
    if (miles == null) return null;

    // Conditional update: distanceMiles must STILL be null at write time, so a
    // concurrent manual entry is never clobbered by a slower lookup.
    const count = await withOrg(orgId, async (tx) => {
      const updated = await tx.load.updateMany({
        // settledOnSettlementId must STILL be null: miles feed per-mile recurring
        // deductions and print $/mi on statements, so writing them onto a load
        // that got settled while this lookup was in flight would retroactively
        // move a finalized statement. Same hard rail the backfill script declares.
        // prisma-not-ok: null IS the intent on both — only fill an empty field on an unsettled load
        where: { id: loadId, orgId, distanceMiles: null, settledOnSettlementId: null },
        data: {
          distanceMiles: miles,
          milesSource: "calculated",
          milesCalculatedAt: new Date(),
        },
      });
      return updated.count;
    });
    return count > 0 ? miles : null;
  } catch {
    return null;
  }
}
