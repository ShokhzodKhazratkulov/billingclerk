import { config } from "dotenv";
import type { PrismaClient } from "@prisma/client";

import {
  TRIP_PILOT_LOAD_ROUTES,
  TRIP_PILOT_EXPECTED_TRIP_COUNT,
  TRIP_PILOT_EXPECTED_TRIP_STOP_COUNT,
  TRIP_PILOT_ORG_ID,
  TRIP_PILOT_ROUTE_LOCATIONS,
} from "../src/lib/trips/pilot-route-fixtures";

config({ path: [".env.local", ".env"], quiet: true });

const write = process.argv.slice(2).includes("--write");
const unknownFlags = process.argv.slice(2).filter((flag) => flag !== "--write");
if (unknownFlags.length > 0) {
  throw new Error(`Unrecognized flags: ${unknownFlags.join(", ")}`);
}

async function main(): Promise<void> {
  const [dbModule, withOrgModule] = await Promise.all([
    import("../src/lib/db"),
    import("../src/lib/with-org"),
  ]);
  // Node 26 + tsx currently double-wraps a CJS-interoperated default export.
  // Normalize that development-runner shape without changing the app module.
  const exported = dbModule.default as unknown as PrismaClient & { default?: PrismaClient };
  const prisma = typeof exported.$disconnect === "function"
    ? exported
    : exported.default;
  if (!prisma || typeof prisma.$disconnect !== "function") {
    throw new Error("Could not resolve the Prisma client for fixture seeding");
  }
  try {
    const summary = await withOrgModule.withOrg(TRIP_PILOT_ORG_ID, async (tx) => {
      const [loads, stops, tripCount] = await Promise.all([
        tx.load.findMany({
          where: {
            orgId: TRIP_PILOT_ORG_ID,
            loadNumber: { in: TRIP_PILOT_LOAD_ROUTES.map(({ loadNumber }) => loadNumber) },
          },
          select: { id: true, loadNumber: true },
        }),
        tx.tripStop.findMany({
          where: { orgId: TRIP_PILOT_ORG_ID },
          select: { id: true, name: true },
        }),
        tx.trip.count({ where: { orgId: TRIP_PILOT_ORG_ID } }),
      ]);
      if (tripCount !== TRIP_PILOT_EXPECTED_TRIP_COUNT) {
        throw new Error(
          `Expected ${TRIP_PILOT_EXPECTED_TRIP_COUNT} pilot Trips, found ${tripCount}`
        );
      }
      if (loads.length !== TRIP_PILOT_LOAD_ROUTES.length) {
        throw new Error(
          `Expected ${TRIP_PILOT_LOAD_ROUTES.length} pilot loads, found ${loads.length}`
        );
      }
      if (stops.length !== TRIP_PILOT_EXPECTED_TRIP_STOP_COUNT) {
        throw new Error(
          `Expected ${TRIP_PILOT_EXPECTED_TRIP_STOP_COUNT} pilot Trip stops, found ${stops.length}`
        );
      }
      const fixtureNames = new Set(Object.keys(TRIP_PILOT_ROUTE_LOCATIONS));
      const unknownStops = stops.filter(({ name }) => !fixtureNames.has(name));
      if (unknownStops.length > 0) {
        throw new Error(
          `Refusing partial seed; ${unknownStops.length} Trip stops have no fixture location`
        );
      }
      if (!write) {
        return {
          trips: tripCount,
          loads: loads.length,
          stops: stops.length,
          loadWrites: 0,
          stopWrites: 0,
        };
      }

      let loadWrites = 0;
      for (const route of TRIP_PILOT_LOAD_ROUTES) {
        const origin = TRIP_PILOT_ROUTE_LOCATIONS[route.origin];
        const destination = TRIP_PILOT_ROUTE_LOCATIONS[route.destination];
        const updated = await tx.load.updateMany({
          where: {
            orgId: TRIP_PILOT_ORG_ID,
            loadNumber: route.loadNumber,
          },
          data: {
            originAddress: origin.address,
            originLat: origin.latitude,
            originLng: origin.longitude,
            destinationAddress: destination.address,
            destLat: destination.latitude,
            destLng: destination.longitude,
          },
        });
        if (updated.count !== 1) {
          throw new Error(`Pilot load ${route.loadNumber} changed during fixture seeding`);
        }
        loadWrites += updated.count;
      }

      let stopWrites = 0;
      for (const stop of stops) {
        const location = TRIP_PILOT_ROUTE_LOCATIONS[
          stop.name as keyof typeof TRIP_PILOT_ROUTE_LOCATIONS
        ];
        const updated = await tx.tripStop.updateMany({
          where: { id: stop.id, orgId: TRIP_PILOT_ORG_ID },
          data: {
            address: location.address,
            city: location.city,
            state: location.state,
            postalCode: location.postalCode,
            latitude: location.latitude,
            longitude: location.longitude,
          },
        });
        if (updated.count !== 1) {
          throw new Error(`Pilot Trip stop ${stop.id} changed during fixture seeding`);
        }
        stopWrites += updated.count;
      }
      return { trips: tripCount, loads: loads.length, stops: stops.length, loadWrites, stopWrites };
    });
    console.log(
      `[trip-pilot-routes] org=${TRIP_PILOT_ORG_ID} mode=${write ? "write" : "dry-run"} ` +
        `trips=${summary.trips} loads=${summary.loads} stops=${summary.stops} ` +
        `loadWrites=${summary.loadWrites} stopWrites=${summary.stopWrites}`
    );
  } finally {
    await prisma.$disconnect();
  }
}

main()
  .catch((error: unknown) => {
    console.error("[trip-pilot-routes] failed", error);
    process.exitCode = 1;
  });
