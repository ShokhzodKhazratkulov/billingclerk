import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ArSnapshot, Prisma } from "@prisma/client";
import pg from "pg";

// Only synchronize real reads; every statement still executes in PostgreSQL
// through the application's actual RLS-scoped withOrg transaction.
const race = vi.hoisted(() => ({
  enabled: false,
  arrivals: 0,
  wait: undefined as Promise<void> | undefined,
  release: undefined as (() => void) | undefined,
  firstWriteAsOf: undefined as Date | undefined,
  firstWrittenRow: undefined as ArSnapshot | undefined,
  closeApp: undefined as (() => Promise<void>) | undefined,
}));
// Give the real withOrg implementation the CI restricted-role client even when
// the rest of the full suite uses its owner connection to seed fixtures.
vi.mock("./db", async (importOriginal) => {
  const url = process.env.RLS_APP_DATABASE_URL;
  if (!url) return importOriginal();
  const [{ PrismaClient }, { PrismaPg }, { default: postgres }] = await Promise.all([
    import("@prisma/client"), import("@prisma/adapter-pg"), import("pg"),
  ]);
  const pool = new postgres.Pool({ connectionString: url, max: 4 });
  race.closeApp = () => pool.end();
  return { default: new PrismaClient({ adapter: new PrismaPg(pool) }) };
});
vi.mock("./with-org", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./with-org")>();
  return {
    ...actual,
    withOrg: <T>(orgId: string, run: (tx: Prisma.TransactionClient) => Promise<T>) =>
      actual.withOrg(orgId, tx => run(new Proxy(tx, {
        get(target, key, receiver) {
          if (key !== "arSnapshot") return Reflect.get(target, key, receiver);
          return new Proxy(target.arSnapshot, {
            get(delegate, method, delegateReceiver) {
              if (method === "findUnique") return async (args: Prisma.ArSnapshotFindUniqueArgs) => {
                const row = await delegate.findUnique(args);
                if (race.enabled && !row) {
                  race.arrivals += 1;
                  if (race.arrivals === 2) race.release?.();
                  await race.wait;
                }
                return row;
              };
              if (method === "upsert") return async (args: Prisma.ArSnapshotUpsertArgs) => {
                const row = await delegate.upsert(args);
                race.firstWriteAsOf ??= row.asOf;
                race.firstWrittenRow ??= row;
                return row;
              };
              if (method === "createMany") return async (args: Prisma.ArSnapshotCreateManyArgs) => {
                const result = await delegate.createMany(args);
                if (result.count > 0) {
                  const data = Array.isArray(args.data) ? args.data[0] : args.data;
                  race.firstWriteAsOf = new Date(data.asOf);
                  race.firstWrittenRow = await delegate.findUniqueOrThrow({
                    where: { orgId_monthKey: { orgId: data.orgId, monthKey: data.monthKey } },
                  });
                }
                return result;
              };
              return Reflect.get(delegate, method, delegateReceiver);
            },
          });
        },
      }))),
  };
});

import prisma from "./db";
import { withOrg } from "./with-org";
import { captureAndPersistArSnapshot, closingMonthKey } from "./ar-snapshot";

const ownerUrl = process.env.TEST_DATABASE_URL;
const appUrl = process.env.RLS_APP_DATABASE_URL;
const orgId = `ar_snapshot_race_${randomUUID().replaceAll("-", "")}`;
describe.skipIf(!ownerUrl || !appUrl)("AR first-capture immutability on PostgreSQL", () => {
  let owner: pg.Pool;
  beforeAll(async () => {
    const ownerAddress = new URL(ownerUrl!);
    const appAddress = new URL(appUrl!);
    expect(["localhost", "127.0.0.1"]).toContain(ownerAddress.hostname);
    expect(appAddress.host).toBe(ownerAddress.host);
    expect(appAddress.pathname).toBe(ownerAddress.pathname);
    owner = new pg.Pool({ connectionString: ownerUrl });
    const roles = await prisma.$queryRaw<Array<{ bypass: boolean; superuser: boolean }>>`
      SELECT rolbypassrls AS bypass, rolsuper AS superuser FROM pg_roles WHERE rolname = current_user
    `;
    expect(roles).toEqual([{ bypass: false, superuser: false }]);
    for (const [tenant, cents] of [[orgId, 100_000], [`${orgId}_other`, 900_000]] as const) {
      await owner.query('INSERT INTO "Organization" (id,name,"updatedAt") VALUES ($1,$2,now())', [tenant, "Synthetic snapshot concurrency"]);
      await owner.query(`INSERT INTO "Load" (id,"orgId",status,origin,destination,"customerName","updatedAt")
        VALUES ($1,$2,'Delivered','Synthetic A','Synthetic B','Synthetic broker',now())`, [`${tenant}_load`, tenant]);
      await owner.query(`INSERT INTO "Financials" (id,"orgId","loadId","grossRate","driverPay","netProfit","invoiceStatus","dueDate")
        VALUES ($1,$2,$3,$4,0,$4,'Sent','2026-09-01T00:00:00'::timestamp)`, [`${tenant}_fin`, tenant, `${tenant}_load`, cents]);
    }
  });
  afterAll(async () => {
    race.enabled = false;
    // Preserve the synthetic rows for diagnosis; complete gates use fresh DBs.
    await owner?.end();
    await prisma.$disconnect();
    await race.closeApp?.();
  });

  it("never rewrites the first capture when two callers both observe no row", async () => {
    race.enabled = true;
    race.wait = new Promise<void>(resolve => { race.release = resolve; });
    const first = new Date("2026-10-01T01:00:00Z");
    const later = new Date("2026-10-02T01:00:00Z");
    const results = await Promise.all([
      captureAndPersistArSnapshot(orgId, first),
      captureAndPersistArSnapshot(orgId, later),
    ]);
    expect(race.arrivals).toBe(2);
    const rows = await owner.query<{ asOf: Date; totalCents: number; currentCents: number; d31_60Cents: number; openInvoiceCount: number }>(
      'SELECT "asOf" AT TIME ZONE \'UTC\' AS "asOf", "totalCents", "currentCents", "d31_60Cents", "openInvoiceCount" FROM "ArSnapshot" WHERE "orgId"=$1 AND "monthKey"=$2::timestamp',
      [orgId, closingMonthKey(first).toISOString()],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0].asOf).toEqual(race.firstWriteAsOf);
    expect(rows.rows[0].totalCents).toBe(100_000);
    expect(rows.rows[0].openInvoiceCount).toBe(1);
    const wonOnFirstDay = race.firstWriteAsOf?.getTime() === first.getTime();
    expect(rows.rows[0].currentCents).toBe(wonOnFirstDay ? 100_000 : 0);
    expect(rows.rows[0].d31_60Cents).toBe(wonOnFirstDay ? 0 : 100_000);
    expect(results.filter(Boolean)).toHaveLength(1);
    race.enabled = false;
    const stored = await withOrg(orgId, tx => tx.arSnapshot.findUnique({
      where: { orgId_monthKey: { orgId, monthKey: closingMonthKey(first) } },
    }));
    expect(stored).toEqual(race.firstWrittenRow);
    expect(await captureAndPersistArSnapshot(orgId, later)).toBeNull();
    const after = await withOrg(orgId, tx => tx.arSnapshot.findUnique({
      where: { orgId_monthKey: { orgId, monthKey: closingMonthKey(first) } },
    }));
    expect(after).toEqual(race.firstWrittenRow);
  });
});
