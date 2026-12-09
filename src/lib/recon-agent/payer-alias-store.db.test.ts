import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";

/**
 * learnPayerAlias's CONFLICT READ against a REAL database (recall fix F3,
 * adversarial re-review F1).
 *
 * The dangerous line is the `findFirst` issued AFTER `ROLLBACK TO SAVEPOINT`:
 * if the tenant GUC did not survive the subtransaction rollback, or the
 * winning row were not visible to the RLS-governed read, the function would
 * return `{result:"exists"}` — and the decide path would then report the
 * REQUESTED customer as linked, toast success, and write an audit row saying
 * so, while the table still maps the key elsewhere. A silent false success
 * (class C-20), unreachable by any mocked tx: every unit fake's
 * `$executeRaw` is `async () => 0`, so the rollback never actually happens
 * there and a broken implementation still passes (C-7 / D-2026-0804-1's
 * lesson verbatim). Hence real Postgres, real savepoint, real RLS.
 *
 * FIXTURE DISCIPLINE (house rule for *.db.test.ts): nothing is deleted on
 * teardown beyond this run's own rows; every assertion is scoped to this
 * run's ids.
 *
 * NEGATIVE CONTROL for whoever edits payer-alias-store.ts next: delete the
 * `ROLLBACK TO SAVEPOINT` line and "a conflicting teach reports the
 * incumbent" must go RED (the aborted tx poisons the conflict read). If it
 * stays green, this file has stopped testing the thing it is named for.
 */
import { withOrg } from "@/lib/with-org";
import { learnPayerAlias, loadPayerResolution } from "./payer-alias-store";
import { linkPayerAlias, lockAndValidatePayerLinkTarget } from "./link-payer";
import { seedPayerAliasesInTx } from "./seed-payer-aliases";
import {
  RUN, ORG_A, ORG_B, ORG_C, ORG_D, CUST_A, CUST_B, CUST_C, CUST_D, CUST_E, CUST_F,
  CUST_DELETE, CUST_SEED_READY, CUST_SEED_MANHEIM, CUST_LATE_READY, CUST_LATE_MANHEIM,
  CUST_DECIDE_READY, LOAD_DECIDE, FIN_DECIDE, DECIDE_REF, KEY,
  DIRECT_KEY, CONCURRENT_DIRECT_NAME, CONCURRENT_DIRECT_KEY, SOLO_READY_LOGISTICS_SEED_ROW_COUNT,
} from "./payer-alias-store.db.fixture";
const URL = process.env.DATABASE_URL;

let pool: pg.Pool;

describe.skipIf(!URL)("learnPayerAlias conflict read — real savepoint, real RLS", () => {
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    for (const [org, name] of [
      [ORG_A, `F3 Payer Alias A ${RUN}`],
      [ORG_B, `F3 Payer Alias B ${RUN}`],
      [ORG_C, `F3 Payer Alias C ${RUN}`],
      [ORG_D, `F3 Payer Alias D ${RUN}`],
    ] as const) {
      await pool.query(
        `INSERT INTO "Organization"("id","name","createdAt","updatedAt") VALUES ($1,$2,now(),now())`,
        [org, name]
      );
    }
    // Customers through withOrg — the tenant tables are RLS-governed, so the
    // seed must run exactly the way the app writes (C-1: a bare insert under a
    // NOBYPASSRLS role would be rejected or invisible).
    await withOrg(ORG_A, async (tx) => {
      await tx.customer.create({ data: { id: CUST_A, orgId: ORG_A, name: `TR Express A ${RUN}` } });
      await tx.customer.create({ data: { id: CUST_B, orgId: ORG_A, name: `TR Express B ${RUN}` } });
      await tx.customer.create({ data: { id: CUST_E, orgId: ORG_A, name: `Direct Winner ${RUN}` } });
      await tx.customer.create({ data: { id: CUST_DELETE, orgId: ORG_A, name: `Delete Target ${RUN}` } });
      await tx.customer.create({ data: { id: CUST_SEED_READY, orgId: ORG_A, name: "Ready Logistics LLC" } });
    });
    await withOrg(ORG_B, async (tx) => {
      await tx.customer.create({ data: { id: CUST_C, orgId: ORG_B, name: `TR Express C ${RUN}` } });
      await tx.customer.create({ data: { id: CUST_D, orgId: ORG_B, name: `TR Express D ${RUN}` } });
    });
    await withOrg(ORG_C, async (tx) => {
      await tx.customer.create({
        data: { id: CUST_LATE_READY, orgId: ORG_C, name: "Ready Logistics LLC" },
      });
    });
    await withOrg(ORG_D, async (tx) => {
      await tx.customer.create({
        data: { id: CUST_DECIDE_READY, orgId: ORG_D, name: "Ready Logistics LLC" },
      });
      await tx.load.create({
        data: {
          id: LOAD_DECIDE,
          orgId: ORG_D,
          origin: "Atlanta, GA",
          destination: "Dallas, TX",
          customerName: "Ready Logistics LLC",
          customerId: CUST_DECIDE_READY,
          loadNumber: DECIDE_REF,
          status: "Delivered",
          paymentMethod: "BILL",
          financials: {
            create: {
              id: FIN_DECIDE,
              orgId: ORG_D,
              grossRate: 88_000,
              driverPay: 70_000,
              netProfit: 18_000,
              invoiceStatus: "Sent",
            },
          },
        },
      });
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  it("a conflicting teach reports the INCUMBENT, never overwrites, and does not poison the surrounding tx", async () => {
    const first = await withOrg(ORG_A, (tx) =>
      learnPayerAlias(tx, ORG_A, { normalizedKey: KEY, customerId: CUST_A, createdByUserId: null, source: "human" })
    );
    expect(first).toEqual({ result: "created" });

    // The conflicting teach AND a follow-up write in the SAME tx: the
    // savepoint must contain the 23505 so the tx still commits its later work
    // (the decide path's audit row + card flip ride exactly this shape).
    const outcome = await withOrg(ORG_A, async (tx) => {
      const learned = await learnPayerAlias(tx, ORG_A, {
        normalizedKey: KEY,
        customerId: CUST_B,
        createdByUserId: null,
        source: "human",
      });
      await tx.customer.update({ where: { id: CUST_B }, data: { name: `TR Express B renamed ${RUN}` } });
      return learned;
    });
    expect(outcome).toEqual({ result: "conflict", existingCustomerId: CUST_A });

    // Nothing overwritten; the follow-up write committed.
    const row = await withOrg(ORG_A, (tx) =>
      tx.customerPayerAlias.findFirst({ where: { orgId: ORG_A, normalizedKey: KEY } })
    );
    expect(row?.customerId).toBe(CUST_A);
    const renamed = await withOrg(ORG_A, (tx) => tx.customer.findFirst({ where: { id: CUST_B } }));
    expect(renamed?.name).toBe(`TR Express B renamed ${RUN}`);
  });

  it("a same-customer repeat under a REAL 23505 reads back as 'exists'", async () => {
    const repeat = await withOrg(ORG_A, (tx) =>
      learnPayerAlias(tx, ORG_A, { normalizedKey: KEY, customerId: CUST_A, createdByUserId: null, source: "human" })
    );
    expect(repeat).toEqual({ result: "exists" });
  });

  it("the post-rollback conflict read is ORG-SCOPED: an identical key in another org names ITS incumbent, not a foreign row", async () => {
    // Same normalizedKey in ORG_B — the (orgId, normalizedKey) unique index
    // permits it, and the conflict read for ORG_B must resolve to ORG_B's own
    // incumbent. If the RLS scope or the where-clause were broken, CUST_A
    // (ORG_A's incumbent, inserted first) could leak into this answer.
    const created = await withOrg(ORG_B, (tx) =>
      learnPayerAlias(tx, ORG_B, { normalizedKey: KEY, customerId: CUST_C, createdByUserId: null, source: "human" })
    );
    expect(created).toEqual({ result: "created" });

    const conflict = await withOrg(ORG_B, (tx) =>
      learnPayerAlias(tx, ORG_B, { normalizedKey: KEY, customerId: CUST_D, createdByUserId: null, source: "human" })
    );
    expect(conflict).toEqual({ result: "conflict", existingCustomerId: CUST_C });
  });

  it("linkPayerAlias reports the effective direct-name winner and creates no shadowed row", async () => {
    const outcome = await withOrg(ORG_A, (tx) =>
      linkPayerAlias(tx, ORG_A, { customerId: CUST_A, payerKey: DIRECT_KEY }, "u-f3")
    );
    expect(outcome).toEqual({ result: "conflict", existingCustomerId: CUST_E });

    const shadow = await withOrg(ORG_A, (tx) =>
      tx.customerPayerAlias.findFirst({ where: { orgId: ORG_A, normalizedKey: DIRECT_KEY } })
    );
    expect(shadow).toBeNull();
  });

  it("serializes a concurrent direct-name create before resolving, then reports that committed winner", async () => {
    let releaseCustomer!: () => void;
    const customerRelease = new Promise<void>((resolve) => {
      releaseCustomer = resolve;
    });
    let customerInserted!: () => void;
    const inserted = new Promise<void>((resolve) => {
      customerInserted = resolve;
    });

    // Hold an uncommitted direct-name customer. Its INSERT owns ROW EXCLUSIVE on Customer;
    // linkPayerAlias must wait at its SHARE lock rather than read a snapshot that cannot see
    // this row and fabricate `created` for an alias the direct name will immediately shadow.
    const customerWrite = withOrg(ORG_A, async (tx) => {
      await tx.customer.create({
        data: { id: CUST_F, orgId: ORG_A, name: CONCURRENT_DIRECT_NAME },
      });
      customerInserted();
      await customerRelease;
    });
    await inserted;

    const appName = `payer-link-${RUN}`;
    let linkSettled = false;
    const link = withOrg(ORG_A, async (tx) => {
      await tx.$executeRaw`SELECT set_config('application_name', ${appName}, true)`;
      return linkPayerAlias(
        tx,
        ORG_A,
        { customerId: CUST_A, payerKey: CONCURRENT_DIRECT_KEY },
        "u-f3"
      );
    }).finally(() => {
      linkSettled = true;
    });

    let observedLockWait = false;
    try {
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline && !linkSettled) {
        const activity = await pool.query<{ wait_event_type: string | null }>(
          `SELECT wait_event_type FROM pg_stat_activity WHERE application_name = $1`,
          [appName]
        );
        if (activity.rows.some((row) => row.wait_event_type === "Lock")) {
          observedLockWait = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } finally {
      releaseCustomer();
    }

    const [, outcome] = await Promise.all([customerWrite, link]);
    expect(observedLockWait).toBe(true);
    expect(outcome).toEqual({ result: "conflict", existingCustomerId: CUST_F });
    const shadow = await withOrg(ORG_A, (tx) =>
      tx.customerPayerAlias.findFirst({
        where: { orgId: ORG_A, normalizedKey: CONCURRENT_DIRECT_KEY },
      })
    );
    expect(shadow).toBeNull();
  });

  it("waits for a concurrent target delete, then revalidates it as missing instead of reaching the alias FK", async () => {
    let releaseDelete!: () => void;
    const deleteRelease = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    let targetDeleted!: () => void;
    const deleted = new Promise<void>((resolve) => {
      targetDeleted = resolve;
    });

    const customerDelete = withOrg(ORG_A, async (tx) => {
      await tx.customer.delete({ where: { id: CUST_DELETE } });
      targetDeleted();
      await deleteRelease;
    });
    await deleted;

    const appName = `payer-delete-${RUN}`;
    let validationSettled = false;
    const validation = withOrg(ORG_A, async (tx) => {
      await tx.$executeRaw`SELECT set_config('application_name', ${appName}, true)`;
      return lockAndValidatePayerLinkTarget(tx, ORG_A, CUST_DELETE);
    }).finally(() => {
      validationSettled = true;
    });

    let observedLockWait = false;
    try {
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline && !validationSettled) {
        const activity = await pool.query<{ wait_event_type: string | null }>(
          `SELECT wait_event_type FROM pg_stat_activity WHERE application_name = $1`,
          [appName]
        );
        if (activity.rows.some((row) => row.wait_event_type === "Lock")) {
          observedLockWait = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } finally {
      releaseDelete();
    }

    const [, targetExists] = await Promise.all([customerDelete, validation]);
    expect(observedLockWait).toBe(true);
    expect(targetExists).toBe(false);
  });

  it("serializes the production seed against a concurrent customer create and replans from the committed namespace", async () => {
    let releaseCustomer!: () => void;
    const customerRelease = new Promise<void>((resolve) => {
      releaseCustomer = resolve;
    });
    let customerInserted!: () => void;
    const inserted = new Promise<void>((resolve) => {
      customerInserted = resolve;
    });

    // Without the seed's SHARE lock, its snapshot could see only Ready Logistics, plan a
    // MANHEIM alias to that customer, then commit after this real Manheim customer. Direct
    // names would win at runtime and the deployed seed report would immediately be false.
    const customerWrite = withOrg(ORG_A, async (tx) => {
      await tx.customer.create({
        data: { id: CUST_SEED_MANHEIM, orgId: ORG_A, name: "Manheim" },
      });
      customerInserted();
      await customerRelease;
    });
    await inserted;

    const appName = `payer-seed-${RUN}`;
    let seedSettled = false;
    const seed = withOrg(ORG_A, async (tx) => {
      await tx.$executeRaw`SELECT set_config('application_name', ${appName}, true)`;
      return seedPayerAliasesInTx(tx, ORG_A, { write: true });
    }).finally(() => {
      seedSettled = true;
    });

    let observedLockWait = false;
    try {
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline && !seedSettled) {
        const activity = await pool.query<{ wait_event_type: string | null }>(
          `SELECT wait_event_type FROM pg_stat_activity WHERE application_name = $1`,
          [appName]
        );
        if (activity.rows.some((row) => row.wait_event_type === "Lock")) {
          observedLockWait = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } finally {
      releaseCustomer();
    }

    const [, result] = await Promise.all([customerWrite, seed]);
    expect(observedLockWait).toBe(true);
    expect(result.rows).toEqual([]);
    const coxFamily = result.skipped.find((skip) => skip.family.includes("MANHEIM"));
    expect(coxFamily).toMatchObject({
      reason: "ambiguous",
      customerIds: expect.arrayContaining([CUST_SEED_READY, CUST_SEED_MANHEIM]),
    });
    const aliases = await withOrg(ORG_A, (tx) =>
      tx.customerPayerAlias.findMany({
        where: {
          orgId: ORG_A,
          normalizedKey: { in: ["COXAUTOMOTIVE", "COXAUTO", "COX", "READYLOGISTICS", "MANHEIM"] },
        },
      })
    );
    expect(aliases).toEqual([]);
  });

  it("suppresses a once-valid seed after a later family customer appears, then lets a human take over the dormant key", async () => {
    const seeded = await withOrg(ORG_C, (tx) =>
      seedPayerAliasesInTx(tx, ORG_C, { write: true })
    );
    expect(seeded.created).toBe(SOLO_READY_LOGISTICS_SEED_ROW_COUNT);

    const before = await withOrg(ORG_C, (tx) => loadPayerResolution(tx, ORG_C));
    expect(before.byNameKey.get("COX")).toBe(CUST_LATE_READY);

    // This Customer is added AFTER deployment/seed. The raw COX seed row still exists, but
    // the Cox family now reaches two distinct customers and must resolve to nothing until a
    // human decides which one this payer label means.
    await withOrg(ORG_C, (tx) =>
      tx.customer.create({
        data: { id: CUST_LATE_MANHEIM, orgId: ORG_C, name: "Manheim" },
      })
    );
    const ambiguous = await withOrg(ORG_C, (tx) => loadPayerResolution(tx, ORG_C));
    expect(ambiguous.byNameKey.get("COX")).toBeUndefined();
    expect(ambiguous.byNameKey.get("READYLOGISTICS")).toBe(CUST_LATE_READY);
    expect(ambiguous.byNameKey.get("MANHEIM")).toBe(CUST_LATE_MANHEIM);

    const linked = await withOrg(ORG_C, (tx) =>
      linkPayerAlias(
        tx,
        ORG_C,
        { customerId: CUST_LATE_MANHEIM, payerKey: "COX" },
        `user-${RUN}`
      )
    );
    expect(linked).toEqual({ result: "created" });
    const afterHuman = await withOrg(ORG_C, (tx) => loadPayerResolution(tx, ORG_C));
    expect(afterHuman.byNameKey.get("COX")).toBe(CUST_LATE_MANHEIM);
    const row = await withOrg(ORG_C, (tx) =>
      tx.customerPayerAlias.findFirst({
        where: { orgId: ORG_C, normalizedKey: "COX" },
        select: { customerId: true, source: true, createdByUserId: true },
      })
    );
    expect(row).toEqual({
      customerId: CUST_LATE_MANHEIM,
      source: "human",
      createdByUserId: `user-${RUN}`,
    });
  });

  it("CAS-serializes two human takeovers of one dormant seed and reports the loser truthfully", async () => {
    let releaseSeedRow!: () => void;
    const seedRowRelease = new Promise<void>((resolve) => {
      releaseSeedRow = resolve;
    });
    let seedRowLocked!: () => void;
    const locked = new Promise<void>((resolve) => {
      seedRowLocked = resolve;
    });

    // Hold the still-seeded COXAUTO row so both human contenders reach the conditional
    // seed→human UPDATE before either can win it. This proves the CAS branch rather than a
    // merely sequential "second caller saw the first" path.
    const blocker = withOrg(ORG_C, async (tx) => {
      await tx.$queryRaw`SELECT id FROM "CustomerPayerAlias" WHERE "orgId" = ${ORG_C} AND "normalizedKey" = 'COXAUTO' FOR UPDATE`;
      seedRowLocked();
      await seedRowRelease;
    });
    await locked;

    const appReady = `payer-seed-cas-ready-${RUN}`;
    const appManheim = `payer-seed-cas-manheim-${RUN}`;
    const teach = (appName: string, customerId: string) =>
      withOrg(ORG_C, async (tx) => {
        await tx.$executeRaw`SELECT set_config('application_name', ${appName}, true)`;
        return learnPayerAlias(tx, ORG_C, {
          normalizedKey: "COXAUTO",
          customerId,
          createdByUserId: `user-${customerId}`,
          source: "human",
        });
      });
    const readyTeach = teach(appReady, CUST_LATE_READY);
    const manheimTeach = teach(appManheim, CUST_LATE_MANHEIM);

    let bothWaiting = false;
    try {
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        const activity = await pool.query<{ application_name: string; wait_event_type: string | null }>(
          `SELECT application_name, wait_event_type FROM pg_stat_activity WHERE application_name = ANY($1)`,
          [[appReady, appManheim]]
        );
        const waitingNames = new Set(
          activity.rows
            .filter((row) => row.wait_event_type === "Lock")
            .map((row) => row.application_name)
        );
        if (waitingNames.has(appReady) && waitingNames.has(appManheim)) {
          bothWaiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    } finally {
      releaseSeedRow();
    }

    const [, readyOutcome, manheimOutcome] = await Promise.all([
      blocker,
      readyTeach,
      manheimTeach,
    ]);
    expect(bothWaiting).toBe(true);
    const outcomes = [readyOutcome, manheimOutcome];
    expect(outcomes.filter((outcome) => outcome.result === "created")).toHaveLength(1);
    const loser = outcomes.find((outcome) => outcome.result === "conflict");
    expect(loser?.result).toBe("conflict");

    const winner = await withOrg(ORG_C, (tx) =>
      tx.customerPayerAlias.findFirst({
        where: { orgId: ORG_C, normalizedKey: "COXAUTO" },
        select: { customerId: true, source: true },
      })
    );
    expect(winner?.source).toBe("human");
    if (loser?.result === "conflict") {
      expect(loser.existingCustomerId).toBe(winner?.customerId);
    }
  });

  // R11 DELETED the last case in this file. It drove `decideReconAction` — the
  // legacy recon decide engine — to prove that an approve WAITS on a concurrent
  // customer-namespace writer before re-resolving the payer. That engine is
  // gone; its money effect now lives in `inbox/actions/handlers/recon-book.ts`,
  // whose own DB-backed crash/lock matrix (`recon-money.db.test.ts`) covers the
  // same property against the surviving path. The nine cases above are
  // untouched: every one of them is about `payer-alias-store.ts` /
  // `link-payer.ts` / `seed-payer-aliases.ts`, none of which the flip changes.
});
