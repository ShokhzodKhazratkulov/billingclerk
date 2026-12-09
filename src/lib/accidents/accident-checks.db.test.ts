import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import {
  seedAccidentFixture,
  teardownAccidentFixtures,
  type AccidentFixtureIds,
} from "../../../tests/helpers/accident-db";

const URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const RUN = `accck_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;

describe.skipIf(!URL)("all ten Accident CHECK constraints execute", () => {
  let owner: pg.Client;
  let ids: AccidentFixtureIds;

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    ids = await seedAccidentFixture(owner, RUN);
  });

  afterAll(async () => {
    await teardownAccidentFixtures(owner, [ids.org]);
    await owner.end();
  });

  const rejects = async (
    sql: string,
    value: unknown,
    constraint: string
  ) => {
    await expect(
      owner.query(`UPDATE "Accident" SET ${sql} WHERE id = $1`, [
        ids.accident,
        value,
      ])
    ).rejects.toMatchObject({ code: "23514", constraint });
  };

  it("driverCondition vocabulary", async () => {
    await rejects(
      '"driverCondition" = $2',
      "Unknown",
      "Accident_driverCondition_check"
    );
  });

  it("preventability vocabulary", async () => {
    await rejects(
      '"preventability" = $2',
      "Maybe",
      "Accident_preventability_check"
    );
  });

  it("reported local time", async () => {
    await rejects(
      '"occurredTime" = $2',
      "24:00",
      "Accident_occurredTime_check"
    );
  });

  it("non-negative bounded counts", async () => {
    await rejects('"fatalities" = $2', -1, "Accident_counts_check");
  });

  it("hospitalized and fatal conditions cannot contradict counts", async () => {
    await rejects(
      '"driverCondition" = $2',
      "Hospitalized",
      "Accident_condition_counts_check"
    );
    await rejects(
      '"driverCondition" = $2',
      "Fatality",
      "Accident_condition_counts_check"
    );
  });

  it("at-scene Injured does not fabricate away-scene injuries", async () => {
    await expect(
      owner.query(
        `UPDATE "Accident"
            SET "driverCondition" = 'Injured', "injuries" = 0
          WHERE id = $1`,
        [ids.accident]
      )
    ).resolves.toMatchObject({ rowCount: 1 });
  });

  it("§382.303 implication cannot be loosened", async () => {
    await expect(
      owner.query(
        `UPDATE "Accident"
            SET "fatalities" = 1, "drugTestRequired" = false,
                "city" = 'Tulsa', "state" = 'OK'
          WHERE id = $1`,
        [ids.accident]
      )
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "Accident_drug_test_rule_check",
    });
  });

  it("does not turn unknown applicability into a federal requirement", async () => {
    await expect(
      owner.query(
        `UPDATE "Accident"
            SET "operatedOnPublicRoadInCommerce" = NULL,
                "fatalities" = 1,
                "drugTestRequired" = false,
                "city" = 'Tulsa', "state" = 'OK'
          WHERE id = $1`,
        [ids.accident]
      )
    ).resolves.toMatchObject({ rowCount: 1 });
  });

  it("does not require testing of a driver recorded as deceased", async () => {
    await expect(
      owner.query(
        `UPDATE "Accident"
            SET "operatedOnPublicRoadInCommerce" = true,
                "driverCondition" = 'Fatality',
                "fatalities" = 1,
                "drugTestRequired" = false,
                "city" = 'Tulsa', "state" = 'OK'
          WHERE id = $1`,
        [ids.accident]
      )
    ).resolves.toMatchObject({ rowCount: 1 });
  });

  it("a completion date requires the test", async () => {
    await rejects(
      '"drugTestCompletedOn" = $2',
      new Date("2026-08-31T00:00:00Z"),
      "Accident_drug_test_completed_check"
    );
  });

  it("text limits are live", async () => {
    await rejects(
      '"narrative" = $2',
      "x".repeat(4001),
      "Accident_text_check"
    );
  });

  it("a recordable row requires a durable driver-name snapshot", async () => {
    await expect(
      owner.query(
        `UPDATE "Accident"
            SET "driverNameSnapshot" = NULL, "city" = 'Tulsa',
                "state" = 'OK', "towAway" = true
          WHERE id = $1`,
        [ids.accident]
      )
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "Accident_recordable_driver_name_check",
    });
  });

  it("a recordable row requires city/town and State", async () => {
    await expect(
      owner.query(
        `UPDATE "Accident"
            SET "driverNameSnapshot" = 'Driver snapshot',
                "city" = NULL, "state" = NULL, "towAway" = true
          WHERE id = $1`,
        [ids.accident]
      )
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "Accident_recordable_location_check",
    });
  });

  it("does not label an out-of-scope private-yard injury recordable", async () => {
    await expect(
      owner.query(
        `UPDATE "Accident"
            SET "driverCondition" = 'NoInjuries',
                "fatalities" = 0, "injuries" = 1, "towAway" = false,
                "operatedOnPublicRoadInCommerce" = false,
                "excludedActivityOnly" = false,
                "driverNameSnapshot" = NULL,
                "city" = NULL, "state" = NULL,
                "drugTestRequired" = false
          WHERE id = $1`,
        [ids.accident]
      )
    ).resolves.toMatchObject({ rowCount: 1 });
  });

  it("retains identity and location while recordability scope needs review", async () => {
    await expect(
      owner.query(
        `UPDATE "Accident"
            SET "injuries" = 1,
                "operatedOnPublicRoadInCommerce" = NULL,
                "excludedActivityOnly" = false,
                "driverNameSnapshot" = NULL,
                "city" = NULL, "state" = NULL
          WHERE id = $1`,
        [ids.accident]
      )
    ).rejects.toMatchObject({
      code: "23514",
      constraint: "Accident_recordable_driver_name_check",
    });
  });
});
