/**
 * Backfill distanceMiles on loads that have none, so RPM stops rendering "—".
 *
 * Only ~1.2% of loads carry miles today (OCR-stated or hand-typed), which means
 * the RPM column, the kanban card, and the statement $/mi line are blank on
 * almost every load. This computes driving miles per LANE (origin/destination
 * city pair) via lib/mileage and writes them back.
 *
 * SAFETY RAILS:
 *  - SETTLED LOADS ARE SKIPPED. distanceMiles feeds per-mile recurring
 *    deductions (settlement-assembly) and prints $/mi on driver statements.
 *    Writing miles onto an already-settled load would retroactively move a
 *    finalized statement. Never do it.
 *  - Loads that already have miles are skipped — a rate-con number always wins.
 *  - Lanes are deduplicated and cached in LaneDistance, so ~1,400 loads cost
 *    ~1,000 provider calls once, and re-runs cost ~0.
 *  - Keyless providers (Nominatim + OSRM public demo). Paced at ~1 req/sec per
 *    Nominatim's usage policy; each lane costs 3 calls.
 *
 * Dry-run by default; --write commits.
 * No API key required.
 * USAGE: node --env-file=.env.local scripts/backfill-lane-miles.mjs [--write] [--limit=N]
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const args = process.argv.slice(2);
const WRITE = args.includes("--write");
const LIMIT = Number(args.find((a) => a.startsWith("--limit="))?.split("=")[1] || 0);

const cs = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString: cs, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

const NOMINATIM_BASE = "https://nominatim.openstreetmap.org";
const OSRM_BASE = "https://router.project-osrm.org";
const METERS_PER_MILE = 1609.344;
// Nominatim's usage policy asks for <=1 req/sec and a real User-Agent. No key.
const USER_AGENT = "BillingClerk/1.0 (lane mileage; +https://github.com/ums222/BillingClerk)";
const PAUSE_MS = 1_100;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function normalizePlaceKey(value) {
  if (!value) return null;
  const cleaned = value
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\s*,\s*/g, ",")
    .replace(/,?\s*(usa|us|united states)$/i, "")
    .trim();
  if (cleaned.length === 0) return null;
  // Insert the missing comma before a trailing 2-letter state ("Jersey City NJ"
  // -> "jersey city,nj"). Mirrors src/lib/mileage/index.ts; keep in lockstep.
  // The leading [a-z.] guard stops a bare two-word city ("new york") from being
  // mangled into "new,yo".
  return cleaned.replace(/(^|[a-z.])\s+([a-z]{2})$/, "$1,$2");
}

// "census"/"statistical" = US Census-designated places (Hauppauge NY, Edgemere
// MD are real towns typed this way). Allowlist, not denylist: unknown types fail
// closed. Keep in lockstep with src/lib/mileage/index.ts.
const PLACE_TYPES = new Set([
  "city", "town", "village", "hamlet", "municipality", "borough",
  "suburb", "county", "state", "administrative", "locality", "place",
  "census", "statistical", "region", "district", "quarter", "neighbourhood",
]);

async function geocode(place) {
  // Query the NORMALIZED form so the state token is always present and the
  // verification below cannot be silently skipped by a missing comma.
  const query = normalizePlaceKey(place) ?? place;
  const url = new URL(`${NOMINATIM_BASE}/search`);
  url.searchParams.set("q", query);
  url.searchParams.set("format", "json");
  url.searchParams.set("limit", "1");
  url.searchParams.set("countrycodes", "us");
  url.searchParams.set("addressdetails", "1");
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  if (!res.ok) return null;
  const body = await res.json();
  const hit = body?.[0];
  if (!hit?.lat || !hit?.lon) return null;
  // Verify the hit landed in the requested state — Nominatim ranks by
  // importance, so "Springfield, MA" can return Springfield, IL. Wrong miles
  // feed per-mile driver deductions, so refuse rather than guess.
  // Reject street/building matches: "New London CT" resolved to a residential
  // court in Las Vegas, producing a 2519mi NJ->NV lane.
  if (hit.addresstype && !PLACE_TYPES.has(hit.addresstype)) return null;
  const requested = query.match(/,\s*([a-z]{2})$/)?.[1]?.toUpperCase();
  if (requested) {
    const returned = hit.address?.["ISO3166-2-lvl4"]?.split("-")[1]?.toUpperCase();
    if (returned && returned !== requested) return null;
  }
  const lat = Number(hit.lat);
  const lng = Number(hit.lon);
  return Number.isFinite(lat) && Number.isFinite(lng) ? [lng, lat] : null;
}

/** Both endpoints must carry a state token; we never guess a bare city. */
function isGeocodableLane(originKey, destinationKey) {
  const ok = (k) => /,\s*[a-z]{2}$/.test(k);
  return ok(originKey) && ok(destinationKey);
}

async function drivingMiles(from, to) {
  const coords = `${from[0]},${from[1]};${to[0]},${to[1]}`;
  const url = new URL(`${OSRM_BASE}/route/v1/driving/${coords}`);
  url.searchParams.set("overview", "false");
  url.searchParams.set("alternatives", "false");
  url.searchParams.set("steps", "false");
  const res = await fetch(url);
  if (!res.ok) return null;
  const body = await res.json();
  if (body.code !== "Ok") return null;
  const meters = body.routes?.[0]?.distance;
  if (meters == null || !Number.isFinite(meters) || meters <= 0) return null;
  const miles = Math.round(meters / METERS_PER_MILE);
  return miles > 0 && miles <= 6_000 ? miles : null;
}

async function main() {
  // Unsettled loads with no miles; usable-lane filtering happens below.
  const loads = await prisma.load.findMany({
    where: {
      distanceMiles: null,
      settledOnSettlementId: null, // prisma-not-ok: null IS the intent — never touch a settled load
      // No origin/destination filter: both columns are NON-NULLABLE in the
      // schema (Load.origin/destination are `String`), so a null check is not
      // just unnecessary, Prisma 7 rejects it outright. Empty/unusable strings
      // are dropped by the normalizePlaceKey + isGeocodableLane guards below.
    },
    select: { id: true, origin: true, destination: true, loadNumber: true },
    orderBy: { createdAt: "desc" },
    ...(LIMIT ? { take: LIMIT } : {}),
  });

  // Group loads by normalized lane so each lane is priced exactly once.
  const lanes = new Map();
  for (const load of loads) {
    const originKey = normalizePlaceKey(load.origin);
    const destinationKey = normalizePlaceKey(load.destination);
    if (!originKey || !destinationKey || originKey === destinationKey) continue;
    if (!isGeocodableLane(originKey, destinationKey)) continue; // bare city — refuse to guess
    const key = `${originKey}|${destinationKey}`;
    if (!lanes.has(key)) {
      lanes.set(key, { originKey, destinationKey, origin: load.origin, destination: load.destination, loads: [] });
    }
    lanes.get(key).loads.push(load);
  }

  console.log(`${loads.length} loads without miles across ${lanes.size} distinct lanes.`);
  console.log(WRITE ? "MODE: WRITE" : "MODE: DRY RUN (pass --write to commit)");

  let priced = 0;
  let failed = 0;
  let updated = 0;
  let fromCache = 0;

  for (const lane of lanes.values()) {
    const cached = await prisma.laneDistance.findUnique({
      where: {
        originKey_destinationKey: {
          originKey: lane.originKey,
          destinationKey: lane.destinationKey,
        },
      },
      select: { miles: true },
    });

    let miles = cached?.miles ?? null;
    if (miles != null) {
      fromCache++;
    } else {
      const from = await geocode(lane.origin);
      await sleep(PAUSE_MS);
      const to = from ? await geocode(lane.destination) : null;
      await sleep(PAUSE_MS);
      miles = from && to ? await drivingMiles(from, to) : null;
      await sleep(PAUSE_MS);

      if (miles == null) {
        failed++;
        console.log(`  ✗ ${lane.origin} → ${lane.destination} (could not resolve)`);
        continue;
      }
      priced++;
      if (WRITE) {
        await prisma.laneDistance.upsert({
          where: {
            originKey_destinationKey: {
              originKey: lane.originKey,
              destinationKey: lane.destinationKey,
            },
          },
          create: {
            originKey: lane.originKey,
            destinationKey: lane.destinationKey,
            miles,
            provider: "osrm+nominatim",
            originLat: from[1],
            originLng: from[0],
            destLat: to[1],
            destLng: to[0],
          },
          update: {},
        });
      }
    }

    console.log(`  ✓ ${lane.origin} → ${lane.destination}: ${miles}mi (${lane.loads.length} load${lane.loads.length === 1 ? "" : "s"})`);

    if (WRITE) {
      // Re-assert distanceMiles IS NULL at write time so a manual entry made
      // while this script was running is never clobbered.
      const res = await prisma.load.updateMany({
        where: {
          id: { in: lane.loads.map((l) => l.id) },
          distanceMiles: null, // prisma-not-ok: null IS the intent — only fill an empty field
          settledOnSettlementId: null, // prisma-not-ok: re-checked at write time
        },
        data: { distanceMiles: miles, milesSource: "calculated", milesCalculatedAt: new Date() },
      });
      updated += res.count;
    } else {
      updated += lane.loads.length;
    }
  }

  console.log(
    `\nLanes priced: ${priced} (cache hits: ${fromCache}, failed: ${failed}). Loads ${WRITE ? "updated" : "would update"}: ${updated}.`
  );
  if (!WRITE) console.log("Nothing was written. Re-run with --write to commit.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
