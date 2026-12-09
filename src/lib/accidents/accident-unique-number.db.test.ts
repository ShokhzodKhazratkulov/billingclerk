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
const RUN = `accuniq_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;

describe.skipIf(!URL)("Accident number is a full unique and remains burned", () => {
  let owner: pg.Client;
  let ids: AccidentFixtureIds;

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    ids = await seedAccidentFixture(owner, RUN, { archived: true });
  });

  afterAll(async () => {
    await teardownAccidentFixtures(owner, [ids.org]);
    await owner.end();
  });

  it("an archived row still owns its counter-minted number", async () => {
    await expect(
      insertAccidentRow(owner, {
        id: `${RUN}_duplicate`,
        orgId: ids.org,
        accidentNumber: "ACC-2026-0001",
      })
    ).rejects.toMatchObject({
      code: "23505",
      constraint: "Accident_orgId_accidentNumber_key",
    });
  });

  it("the same number is legal in another tenant", async () => {
    const other = await seedAccidentFixture(owner, `${RUN}_other`, {
      archived: true,
    });
    expect(other.accident).toBeTruthy();
    await teardownAccidentFixtures(owner, [other.org]);
  });
});
