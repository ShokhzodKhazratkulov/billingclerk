import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "@prisma/client";
import { CREDIT_LIMIT_MODE_KEY } from "@/lib/credit-limit";
import {
  evaluateCustomerCreditForLoadTx,
  readCustomerCreditFactsTx,
} from "@/lib/credit-limit-server";

/**
 * ACC-10 PostgreSQL 18 gate. TEST_DATABASE_URL is the owner fixture connection;
 * RLS_APP_DATABASE_URL is the exact NOBYPASSRLS role used by the application.
 * Both must point at a disposable database/fork.
 */
const OWNER_URL = process.env.TEST_DATABASE_URL;
const APP_URL = process.env.RLS_APP_DATABASE_URL;
const RUN = `acc10_${process.pid}_${Date.now()}_${randomUUID().slice(0, 8)}`;
const ORG_ID = `${RUN}_org`;
const CUSTOMER_ID = `${RUN}_customer`;

describe.skipIf(!OWNER_URL || !APP_URL)(
  "ACC-10 serialized credit enforcement (PostgreSQL 18 + rls_app)",
  () => {
    let ownerPool: pg.Pool;
    let appPool: pg.Pool;
    let owner: PrismaClient;
    let app: PrismaClient;

    beforeAll(async () => {
      ownerPool = new pg.Pool({ connectionString: OWNER_URL, max: 4 });
      appPool = new pg.Pool({
        connectionString: APP_URL,
        max: 6,
        application_name: "wavec_acc10_app",
      });
      owner = new PrismaClient({ adapter: new PrismaPg(ownerPool) });
      app = new PrismaClient({ adapter: new PrismaPg(appPool) });

      await owner.organization.create({
        data: { id: ORG_ID, name: `ACC-10 ${RUN}` },
      });
      await owner.customer.create({
        data: {
          id: CUSTOMER_ID,
          orgId: ORG_ID,
          name: `Broker ${RUN}`,
          creditLimitCents: 100_000,
        },
      });
      await owner.orgConfig.create({
        data: {
          id: `${RUN}_policy`,
          orgId: ORG_ID,
          key: CREDIT_LIMIT_MODE_KEY,
          value: "block",
          isSecret: false,
        },
      });
      await owner.load.create({
        data: {
          id: `${RUN}_seed_load`,
          orgId: ORG_ID,
          customerId: CUSTOMER_ID,
          customerName: `Broker ${RUN}`,
          origin: "Dallas, TX",
          destination: "Austin, TX",
          financials: {
            create: {
              id: `${RUN}_seed_financials`,
              orgId: ORG_ID,
              grossRate: 40_000,
              driverPay: 30_000,
              netProfit: 10_000,
            },
          },
        },
      });
    });

    afterAll(async () => {
      if (owner) {
        await owner.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.p6_canonical_write', 'on', true)`;
          await tx.organization.deleteMany({ where: { id: ORG_ID } });
        });
      }
      await app?.$disconnect();
      await owner?.$disconnect();
      await appPool?.end();
      await ownerPool?.end();
    });

    async function setOrg(tx: Prisma.TransactionClient): Promise<void> {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    }

    async function waitForAdvisoryWaiter(): Promise<void> {
      const started = Date.now();
      for (;;) {
        const rows = await owner.$queryRaw<Array<{ waiting: number }>>`
          SELECT count(*)::int AS waiting
            FROM pg_locks l
            JOIN pg_stat_activity a ON a.pid = l.pid
           WHERE NOT l.granted
             AND l.locktype = 'advisory'
             AND a.application_name = 'wavec_acc10_app'
        `;
        if ((rows[0]?.waiting ?? 0) > 0) return;
        if (Date.now() - started > 5_000) {
          throw new Error("expected the second booking to wait on the customer credit lock");
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }

    it("lets only one of two concurrent loads cross the remaining headroom", async () => {
      let releaseFirst!: () => void;
      let firstCreated!: () => void;
      const release = new Promise<void>((resolve) => { releaseFirst = resolve; });
      const created = new Promise<void>((resolve) => { firstCreated = resolve; });

      const book = (suffix: string, hold = false) => app.$transaction(async (tx) => {
        await setOrg(tx);
        const decision = await evaluateCustomerCreditForLoadTx(tx, {
          orgId: ORG_ID,
          customerId: CUSTOMER_ID,
          newLoadCents: 40_000,
        });
        if (decision?.verdict === "block") return "blocked" as const;
        await tx.load.create({
          data: {
            id: `${RUN}_${suffix}_load`,
            orgId: ORG_ID,
            customerId: CUSTOMER_ID,
            customerName: `Broker ${RUN}`,
            origin: "Dallas, TX",
            destination: "Houston, TX",
            financials: {
              create: {
                id: `${RUN}_${suffix}_financials`,
                orgId: ORG_ID,
                grossRate: 40_000,
                driverPay: 30_000,
                netProfit: 10_000,
              },
            },
          },
        });
        if (hold) {
          firstCreated();
          await release;
        }
        return "created" as const;
      }, { timeout: 20_000 });

      const first = book("first", true);
      await created;
      const second = book("second");
      await waitForAdvisoryWaiter();
      releaseFirst();

      expect(await Promise.all([first, second])).toEqual(["created", "blocked"]);

      const finalFacts = await app.$transaction(async (tx) => {
        await setOrg(tx);
        return readCustomerCreditFactsTx(tx, ORG_ID, CUSTOMER_ID);
      });
      expect(finalFacts).toMatchObject({
        customerId: CUSTOMER_ID,
        limitCents: 100_000,
        exposureCents: 80_000,
        mode: "block",
      });
    });

    it("enforces the database CHECK and tenant scope through rls_app", async () => {
      await expect(app.$transaction(async (tx) => {
        await setOrg(tx);
        await tx.customer.updateMany({
          where: { id: CUSTOMER_ID, orgId: ORG_ID },
          data: { creditLimitCents: -1 },
        });
      })).rejects.toThrow(/Customer_creditLimitCents_nonnegative/);

      const hidden = await app.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_org', ${`${RUN}_other_org`}, true)`;
        return tx.customer.findFirst({ where: { id: CUSTOMER_ID } });
      });
      expect(hidden).toBeNull();
    });
  },
);
