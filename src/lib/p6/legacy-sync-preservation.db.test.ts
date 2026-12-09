import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { syncLegacyLoadAggregateTx } from "./legacy-sync";
import { normalizeVehicleCollection } from "./vehicle-contract";
import { deleteLoadsWithP6Mirrors } from "../../../tests/helpers/p6-cleanup";

const url = process.env.DATABASE_URL;
const orgId = `org-smoke-${randomUUID()}`;
const details = [
  { vehicleInfo: "2023 Toyota Camry QA", rawVin: "1HGCM82633A004356", vehicleType: "Sedan", vehicleColor: "Black", vehicleWeight: "3,400 lb", vehicleDimensions: "193 x 72 x 57 in", vehicleLotNumber: "QA-LOT-01" },
  { vehicleInfo: "2024 Honda Accord QA", rawVin: "1HGCM82633A004357", vehicleType: "Sedan", vehicleColor: "Silver", vehicleWeight: "3,300 lb", vehicleDimensions: "196 x 73 x 57 in", vehicleLotNumber: "QA-LOT-02" },
];

// HS-004: exercise the actual writer and PostgreSQL triggers together. The
// deployed notes-only PUT calls this sync after its scalar update.
describe.skipIf(!url)("canonical vehicles survive legacy aggregate synchronization", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: url, max: 2 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.organization.create({ data: { id: orgId, name: "Smoke vehicle preservation QA" } });
  });
  afterAll(async () => {
    try {
      if (prisma) {
        await inOrg((tx) => deleteLoadsWithP6Mirrors(tx, orgId));
        await prisma.organization.deleteMany({ where: { id: orgId } });
      }
    } finally {
      await prisma?.$disconnect();
      await pool?.end();
    }
  });

  async function inOrg<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${orgId}, true)`;
      return work(tx);
    });
  }
  async function seed() {
    return inOrg(async (tx) => {
      const load = await tx.load.create({ data: {
        orgId, customerName: "QA Broker", origin: "QA Austin", destination: "QA Dallas",
        vehicleCount: 2, vehicleInfo: details[0].vehicleInfo, vin: details[0].rawVin,
        specialInstructions: "QA ONLY. Gate QA-8642. Call nobody.",
      } });
      await syncLegacyLoadAggregateTx(tx, orgId, load.id, {
        vehicles: normalizeVehicleCollection({ vehicles: details, source: "manual" }),
      });
      return load.id;
    });
  }
  function readVehicles(loadId: string) {
    return inOrg((tx) => tx.vehicle.findMany({
      where: { orgId, assignedLoadId: loadId, voidedAt: null }, orderBy: { position: "asc" },
      select: { id: true, position: true, vehicleInfo: true, rawVin: true, normalizedVin: true,
        vehicleType: true, vehicleColor: true, vehicleWeight: true, vehicleDimensions: true,
        vehicleLotNumber: true, source: true, needsReview: true },
    }));
  }

  it.each([
    { additionalNotes: "QA ONLY notes-only update" },
    { specialInstructions: "QA ONLY changed gate" },
    { status: "InTransit" },
    { distanceMiles: 201 },
  ])("preserves every attribute, stable identity and review state after %j", async (patch) => {
    const loadId = await seed();
    const before = await readVehicles(loadId);
    expect(before).toHaveLength(2);
    expect(before[1]).toMatchObject(details[1]);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await inOrg(async (tx) => {
        await tx.load.update({ where: { id: loadId }, data: patch });
        await syncLegacyLoadAggregateTx(tx, orgId, loadId);
      });
      expect(await readVehicles(loadId)).toEqual(before);
    }
  });
});
