import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { INT32_MAX } from "./derive";
import { MAX_ROADSIDE_VIOLATIONS } from "./vocabulary";
import { VALID_VIOLATION, countRows, ctx, vctx, inspectionRow, jsonRequest, seedDriver, seedOrg, teardownOrg } from "../../../tests/helpers/roadside-db";

/**
 * C-5 db half (ARCH-SPEC-tree2 §8.4): the wire carries INTEGER CENTS. Every
 * dollar-string / locale-comma / float / negative / over-cap / null / absent
 * fine is a 400 with the violation count AND the rollup unchanged; 50000 →
 * 201 and rollup 50000; 0 → 201 (a $0 fine is legal). Overflow (refute F6):
 * 21 violations at the $1M cap fit (2.1e9); the 22nd at the cap is a 422
 * fine-total-overflow with count 21 and rollup unchanged — never a 500; a
 * no-op replace is a 200; an update that crosses INT32_MAX is a 422.
 *
 * Falsified by (a) changing validation.ts's `cents` to
 * z.union([z.number(), z.string()]).transform(toCents) — the silent-coerce
 * shape → "500,00"/"abc" become 201 with 50000 / 0 → red; (b) deleting the
 * wouldOverflow pre-check in addViolation → the 22nd is a 500 → red.
 */
const URL = process.env.DATABASE_URL;
const RUN = `rfb-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_ID = `org-${RUN}`;
const DRIVER_ID = `drv-${RUN}`;
const session = { orgId: ORG_ID, role: "dispatcher", email: "d@example.com", userId: `user-${RUN}` };
vi.mock("@/lib/require-role", () => ({ requireRole: vi.fn(async () => session) }));
vi.mock("@/lib/observe", () => ({ captureError: vi.fn() }));

import { POST as postInspection } from "@/app/api/safety/roadside/route";
import { POST as postViolation } from "@/app/api/safety/roadside/[id]/violations/route";
import { PATCH as patchViolation } from "@/app/api/safety/roadside/[id]/violations/[violationId]/route";

const CAP = 100_000_000;

describe.skipIf(!URL)("roadside fine boundary (C-5, §8.4)", () => {
  let pool: pg.Pool;
  let inspectionId = "";

  const createInspection = async () => {
    const res = await postInspection(jsonRequest("/api/safety/roadside", "POST", { reportNumber: `F-${randomUUID().slice(0, 12)}`, inspectionDate: "2026-08-30", level: 2, driverId: DRIVER_ID }));
    expect(res.status).toBe(201);
    return (await res.json()).inspection.id as string;
  };
  const post = (id: string, fineCents: unknown) =>
    postViolation(jsonRequest(`/api/safety/roadside/${id}/violations`, "POST", fineCents === undefined ? { ...VALID_VIOLATION, fineCents: undefined } : { ...VALID_VIOLATION, fineCents }), ctx(id));

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    await seedOrg(pool, ORG_ID, `RFB ${RUN}`);
    await seedDriver(pool, ORG_ID, DRIVER_ID, `Driver ${RUN}`);
    inspectionId = await createInspection();
  });
  afterAll(async () => {
    await teardownOrg(pool, ORG_ID);
    await pool.end();
  });

  it.each([
    ["\"$500.00\"", "$500.00"],
    ["\"500,00\" (locale comma)", "500,00"],
    ["\"1,200,000\"", "1,200,000"],
    ["\"\"", ""],
    ["\"abc\"", "abc"],
    ["null", null],
    ["absent", undefined],
    ["500.5 (float)", 500.5],
    ["-1", -1],
    ["100000001 (over the $1M cap)", 100_000_001],
  ])("fineCents %s → 400, violation count and rollup unchanged", async (_label, fineCents) => {
    const countBefore = await countRows(pool, "RoadsideViolation", ORG_ID);
    const rowBefore = await inspectionRow(pool, inspectionId);
    const res = await post(inspectionId, fineCents);
    expect(res.status).toBe(400);
    expect(await countRows(pool, "RoadsideViolation", ORG_ID)).toBe(countBefore);
    expect((await inspectionRow(pool, inspectionId))!.totalFineCents).toBe(rowBefore!.totalFineCents);
  });

  it("50000 → 201 and the rollup reads 50000; 0 → 201 and the rollup is unchanged (a $0 fine is legal)", async () => {
    expect((await post(inspectionId, 50000)).status).toBe(201);
    expect((await inspectionRow(pool, inspectionId))!.totalFineCents).toBe(50000);
    expect((await post(inspectionId, 0)).status).toBe(201);
    expect((await inspectionRow(pool, inspectionId))!.totalFineCents).toBe(50000);
    expect(await countRows(pool, "RoadsideViolation", ORG_ID)).toBe(2);
  });

  it("bounds one inspection at 100 violations under the parent lock", async () => {
    const boundedId = await createInspection();
    const idPrefix = `limit-${randomUUID()}-`;
    await pool.query(
      `INSERT INTO "RoadsideViolation"
        ("id", "orgId", "inspectionId", "section", "description",
         "outOfService", "unitType", "fineCents", "updatedAt")
       SELECT $3 || n::text, $1, $2, 'limit', 'capacity fixture',
              false, 'Driver', 0, CURRENT_TIMESTAMP
       FROM generate_series(1, $4::int) AS n`,
      [ORG_ID, boundedId, idPrefix, MAX_ROADSIDE_VIOLATIONS]
    );

    const res = await post(boundedId, 0);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: "violation-limit-reached",
      count: MAX_ROADSIDE_VIOLATIONS,
      max: MAX_ROADSIDE_VIOLATIONS,
    });
    const count = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "RoadsideViolation" WHERE "inspectionId" = $1`,
      [boundedId]
    );
    expect(count.rows[0].n).toBe(MAX_ROADSIDE_VIOLATIONS);
  });

  describe("overflow (F6): the Int32 column is refused BEFORE the write with a typed 422, never a 500", () => {
    let overflowId = "";
    const capIds: string[] = [];
    let smallId = "";

    it("21 violations at the $1M cap all 201 and the rollup reads 2,100,000,000", async () => {
      overflowId = await createInspection();
      for (let i = 0; i < 21; i += 1) {
        const res = await post(overflowId, CAP);
        expect(res.status, `violation ${i + 1}`).toBe(201);
        capIds.push((await res.json()).violation.id);
      }
      expect((await inspectionRow(pool, overflowId))!.totalFineCents).toBe(21 * CAP);
    });

    it("the 22nd at the cap → 422 fine-total-overflow; count still 21; rollup unchanged", async () => {
      const res = await post(overflowId, CAP);
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ error: "fine-total-overflow", totalFineCents: 21 * CAP, maxCents: INT32_MAX });
      const n = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM "RoadsideViolation" WHERE "inspectionId" = $1`, [overflowId]);
      expect(n.rows[0].n).toBe(21);
      expect((await inspectionRow(pool, overflowId))!.totalFineCents).toBe(21 * CAP);
    });

    it("a 22nd that lands EXACTLY on INT32_MAX is accepted; a 23rd of 1 cent is refused", async () => {
      const res = await post(overflowId, INT32_MAX - 21 * CAP);
      expect(res.status).toBe(201);
      smallId = (await res.json()).violation.id;
      expect((await inspectionRow(pool, overflowId))!.totalFineCents).toBe(INT32_MAX);
      expect((await post(overflowId, 1)).status).toBe(422);
    });

    it("PATCH a cap violation to the cap (no-op replace) → 200; PATCH the small one up by 1 cent (crosses) → 422, rollup unchanged", async () => {
      const noop = await patchViolation(jsonRequest(`/api/safety/roadside/${overflowId}/violations/${capIds[0]}`, "PATCH", { fineCents: CAP }), vctx(overflowId, capIds[0]));
      expect(noop.status).toBe(200);
      const cross = await patchViolation(
        jsonRequest(`/api/safety/roadside/${overflowId}/violations/${smallId}`, "PATCH", { fineCents: INT32_MAX - 21 * CAP + 1 }),
        vctx(overflowId, smallId)
      );
      expect(cross.status).toBe(422);
      expect((await cross.json()).error).toBe("fine-total-overflow");
      expect((await inspectionRow(pool, overflowId))!.totalFineCents).toBe(INT32_MAX);
    });
  });
});
