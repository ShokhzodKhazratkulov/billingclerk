import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import {
  insertAccidentRow,
  seedAccidentFixture,
  teardownAccidentFixtures,
  type AccidentFixtureIds,
} from "../../../tests/helpers/accident-db";

const URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const RUN = `accrst_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;
const RESTRICT_CODES = ["23001", "23503"];

describe.skipIf(!URL)("Accident retained-evidence FKs are RESTRICT on PG18", () => {
  let owner: pg.Client;
  let ids: AccidentFixtureIds;
  const subject = {
    driver: `${RUN}_driver_only`,
    truck: `${RUN}_truck_only`,
    trailer: `${RUN}_trailer_only`,
    trip: `${RUN}_trip_only`,
    load: `${RUN}_load_only`,
    doc: `${RUN}_doc`,
    historicalDoc: `${RUN}_historical_doc`,
    version: `${RUN}_version`,
    historicalVersion: `${RUN}_historical_version`,
    claimAccident: `${RUN}_claim_accident`,
    claim: `${RUN}_claim`,
  };

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    ids = await seedAccidentFixture(owner, RUN);
    await owner.query(
      `INSERT INTO "Driver" (id,"orgId",name,"updatedAt") VALUES ($1,$2,'Only driver',now())`,
      [subject.driver, ids.org]
    );
    await owner.query(
      `INSERT INTO "Truck" (id,"orgId","unitNumber","updatedAt") VALUES ($1,$2,$3,now())`,
      [subject.truck, ids.org, `ONLY-TRK-${RUN}`]
    );
    await owner.query(
      `INSERT INTO "Trailer" (id,"orgId","unitNumber","trailerType","nominalVehicleCapacity","updatedAt")
       VALUES ($1,$2,$3,'CarHauler',9,now())`,
      [subject.trailer, ids.org, `ONLY-TRL-${RUN}`]
    );
    await owner.query(
      `INSERT INTO "Trip" (id,"orgId","tripNumber","updatedAt") VALUES ($1,$2,$3,now())`,
      [subject.trip, ids.org, `ONLY-TRIP-${RUN}`]
    );
    await owner.query(
      `INSERT INTO "Load"
         (id,"orderId","orgId",origin,destination,"customerName","customerId",
          status,"loadNumber","splitSequence","updatedAt")
       VALUES ($1,$2,$3,'Dallas, TX','Austin, TX','Broker',$4,'Pending',$5,2,now())`,
      [subject.load, ids.order, ids.org, ids.customer, `ONLY-L-${RUN}`]
    );
    await owner.query(
      `INSERT INTO "ComplianceDoc"
         (id,"orgId","subjectType","docClass",category,"archivedAt","updatedAt")
       VALUES ($1,$2,'Org','Filing','AccidentReport',now(),now())`,
      [subject.doc, ids.org]
    );
    await owner.query(
      `INSERT INTO "ComplianceDocVersion"
         (id,"orgId","docId","docClass","fileKey",filename)
       VALUES ($1,$2,$3,'Filing',$4,'report.pdf')`,
      [
        subject.version,
        ids.org,
        subject.doc,
        `documents/compliance-docs/${ids.org}/report.pdf`,
      ]
    );
    await owner.query(
      `INSERT INTO "ComplianceDoc"
         (id,"orgId","subjectType","docClass",category,"updatedAt")
       VALUES ($1,$2,'Org','Filing','AccidentReport',now())`,
      [subject.historicalDoc, ids.org]
    );
    await owner.query(
      `INSERT INTO "ComplianceDocVersion"
         (id,"orgId","docId","docClass","fileKey",filename)
       VALUES ($1,$2,$3,'Filing',$4,'historical-report.pdf')`,
      [
        subject.historicalVersion,
        ids.org,
        subject.historicalDoc,
        `documents/compliance-docs/${ids.org}/historical-report.pdf`,
      ]
    );
    for (const [suffix, pointer] of [
      ["driver", { driverId: subject.driver }],
      ["truck", { truckId: subject.truck }],
      ["trailer", { trailerId: subject.trailer }],
      ["trip", { tripId: subject.trip }],
      ["load", { loadId: subject.load }],
    ] as const) {
      await insertAccidentRow(owner, {
        id: `${RUN}_acc_${suffix}`,
        orgId: ids.org,
        accidentNumber: `ACC-2026-${String(
          2 + ["driver", "truck", "trailer", "trip", "load"].indexOf(suffix)
        ).padStart(4, "0")}`,
        ...pointer,
      });
    }
    await insertAccidentRow(owner, {
      id: `${RUN}_acc_version`,
      orgId: ids.org,
      accidentNumber: "ACC-2026-0007",
    });
    await owner.query(
      `UPDATE "Accident" SET "policeReportVersionId" = $2 WHERE id = $1`,
      [`${RUN}_acc_version`, subject.version]
    );
    await insertAccidentRow(owner, {
      id: `${RUN}_acc_history`,
      orgId: ids.org,
      accidentNumber: "ACC-2026-0008",
    });
    await owner.query(
      `INSERT INTO "AccidentPoliceReport"
         (id,"orgId","accidentId","docVersionId")
       VALUES ($1,$2,$3,$4)`,
      [
        `${RUN}_history_link`,
        ids.org,
        `${RUN}_acc_history`,
        subject.historicalVersion,
      ]
    );
    await insertAccidentRow(owner, {
      id: subject.claimAccident,
      orgId: ids.org,
      accidentNumber: "ACC-2026-0009",
    });
    await owner.query(
      `INSERT INTO "Claim"
         (id,"orgId","claimNumber","claimType",status,"reportedDate","accidentId","updatedAt")
       VALUES ($1,$2,$3,'Other','Open',now(),$4,now())`,
      [subject.claim, ids.org, `CLM-202608-${RUN.slice(-4)}`, subject.claimAccident]
    );
  });

  afterAll(async () => {
    await teardownAccidentFixtures(owner, [ids.org]);
    await owner.end();
  });

  const blocked = async (
    table: string,
    id: string,
    constraint: string
  ) => {
    try {
      await owner.query(`DELETE FROM "${table}" WHERE id = $1`, [id]);
      throw new Error(`expected ${constraint} to refuse`);
    } catch (error) {
      const pgError = error as { code?: string; constraint?: string };
      expect(RESTRICT_CODES).toContain(pgError.code);
      expect(pgError.constraint).toBe(constraint);
    }
  };

  it.each([
    ["Driver", () => subject.driver, "Accident_orgId_driverId_fkey"],
    ["Truck", () => subject.truck, "Accident_orgId_truckId_fkey"],
    ["Trailer", () => subject.trailer, "Accident_orgId_trailerId_fkey"],
    ["Trip", () => subject.trip, "Accident_orgId_tripId_fkey"],
    ["Load", () => subject.load, "Accident_orgId_loadId_fkey"],
    [
      "ComplianceDocVersion",
      () => subject.version,
      "Accident_orgId_policeReportVersionId_fkey",
    ],
  ])("blocks deletion of retained %s", async (table, id, constraint) => {
    await blocked(table, id(), constraint);
  });

  it("blocks deleting an Accident cited by a live Claim", async () => {
    await blocked(
      "Accident",
      subject.claimAccident,
      "Claim_orgId_accidentId_fkey"
    );
  });

  it("blocks deleting a historical report version even when it is not the latest pointer", async () => {
    await blocked(
      "ComplianceDocVersion",
      subject.historicalVersion,
      "AccidentPoliceReport_orgId_docVersionId_fkey"
    );
  });
});
