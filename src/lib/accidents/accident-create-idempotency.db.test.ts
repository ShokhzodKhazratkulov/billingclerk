import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { withOrg } from "@/lib/with-org";
import {
  seedAccidentFixture,
  teardownAccidentFixtures,
  type AccidentFixtureIds,
} from "../../../tests/helpers/accident-db";
import { createAccident, type AccidentActor } from "./write";

vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

const URL = process.env.DATABASE_URL?.replace(
  "sslmode=require",
  "sslmode=verify-full"
);
const RUN = `accidem_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;

describe.skipIf(!URL)("Accident durable create idempotency", () => {
  let owner: pg.Client;
  let ids: AccidentFixtureIds;
  let actor: AccidentActor;

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: URL });
    await owner.connect();
    ids = await seedAccidentFixture(owner, RUN);
    actor = {
      session: {
        orgId: ids.org,
        role: "admin",
        email: "admin@example.test",
        userId: `user_${RUN}`,
      },
      route: "test.accident.idempotency",
    };
  });

  afterAll(async () => {
    await teardownAccidentFixtures(owner, [ids.org]);
    await owner.end();
  });

  const input = (requestId: string, narrative: string | null = null) => ({
    requestId,
    occurredOn: "2027-08-30",
    fatalities: 0,
    injuries: 0,
    towAway: false,
    hazmatRelease: false,
    driverCondition: "NoInjuries" as const,
    driverReceivedMovingTrafficCitationWithin32Hours: false,
    operatedOnPublicRoadInCommerce: null,
    part382CoveredAndSafetySensitive: null,
    excludedActivityOnly: null,
    narrative,
  });

  it("converges simultaneous duplicates and rolls back the losing sequence bump", async () => {
    const requestId = randomUUID();
    const [a, b] = await Promise.all([
      withOrg(ids.org, (tx) =>
        createAccident(tx, ids.org, input(requestId), actor, true)
      ),
      withOrg(ids.org, (tx) =>
        createAccident(tx, ids.org, input(requestId), actor, true)
      ),
    ]);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.accident.id).toBe(b.accident.id);
    expect([a.replayed, b.replayed].sort()).toEqual([false, true]);

    const rows = await owner.query(
      `SELECT id FROM "Accident"
        WHERE "orgId" = $1 AND "createRequestId" = $2`,
      [ids.org, requestId]
    );
    expect(rows.rowCount).toBe(1);
    const counter = await owner.query<{ value: string }>(
      `SELECT value FROM "AppConfig" WHERE key = $1`,
      [`accident_seq:2027:${ids.org}`]
    );
    expect(counter.rows[0].value).toBe("1");
  });

  it("replays after a committed result is lost and conflicts on changed input", async () => {
    const requestId = randomUUID();
    let committedId = "";
    await expect(
      withOrg(ids.org, (tx) =>
        createAccident(tx, ids.org, input(requestId), actor, true)
      ).then((result) => {
        if (!result.ok) throw new Error(result.refusal.code);
        committedId = result.accident.id;
        throw new Error("simulated lost COMMIT acknowledgment");
      })
    ).rejects.toThrow("simulated lost COMMIT acknowledgment");

    const replay = await withOrg(ids.org, (tx) =>
      createAccident(tx, ids.org, input(requestId), actor, true)
    );
    expect(replay).toMatchObject({
      ok: true,
      replayed: true,
      accident: { id: committedId },
    });

    const conflict = await withOrg(ids.org, (tx) =>
      createAccident(
        tx,
        ids.org,
        input(requestId, "changed retry"),
        actor,
        true
      )
    );
    expect(conflict).toMatchObject({
      ok: false,
      refusal: { code: "idempotency-conflict", status: 409 },
    });
  });
});
