import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { markPaidTx as markPaidTxImpl, type MarkPaidArgs } from "./mark-paid";

type TestMarkPaidArgs = Omit<MarkPaidArgs, "actorKind" | "postedByEmail" | "requestId">;
const markPaidTx = (
  tx: Parameters<typeof markPaidTxImpl>[0],
  orgId: string,
  args: TestMarkPaidArgs,
) => markPaidTxImpl(tx, orgId, {
  requestId: `mark-paid-concurrency:${args.financialsId}:${args.paymentReference ?? "none"}`,
  actorKind: "user",
  postedByEmail: "owner@example.com",
  ...args,
});

/**
 * D-2026-0804-2 (defect class C-7 / C-1) — the regression net for the lost
 * update in `markPaidTx`.
 *
 * `markPaidTx` read the Financials row with a plain `findFirst`, computed its
 * append-once and fill-ref-only-if-empty guards from that snapshot, then issued
 * an unguarded `updateMany` whose affected-row count was discarded. Two writers
 * booking the same invoice concurrently therefore both saw the same pre-state,
 * both decided to write, and the second silently overwrote the first. Nobody
 * was told: both callers received a successful result.
 *
 * This is reachable WITHOUT two humans — two of the four unlocked money writers
 * are unattended crons, and the QBO sync holds its read-to-write window open
 * across an HTTP round-trip per row.
 *
 * These tests need a REAL database. The defect is a PostgreSQL concurrency
 * behaviour: a mocked client cannot lose an update, so a mock-based test passes
 * against the broken code and proves nothing. They follow the repository's
 * live-DB convention and skip cleanly when no database is configured.
 *
 * NEGATIVE CONTROL for whoever edits mark-paid.ts next: remove the
 * `FOR UPDATE` lock and "two concurrent bookings do not lose one" must go RED.
 */
// Explicit disposable integration database only. Never inherit a production
// DATABASE_URL merely because the unit suite happens to run in that shell.
const DB_URL = process.env.TEST_DATABASE_URL;

const ORG_ID = "markpaid_conc_org";

/**
 * Fresh ids per test instead of a delete-and-recreate fixture. The P6
 * normalized-money model mirrors every Financials write into OrderFinancials
 * and enforces cents conservation with DB triggers that REFUSE the deletes a
 * teardown would need ("P6 normalized money must be removed by the governed
 * draft cleanup", "P6 confirmed Order allocation does not conserve exact
 * cents"). Creating new rows sidesteps those invariants entirely rather than
 * working around them, which keeps this test about markPaidTx.
 */
const RUN_ID = `${Date.now().toString(36)}`;
let fixtureSeq = 0;
let LOAD_ID = "";
let FIN_ID = "";

describe.skipIf(!DB_URL)("markPaidTx concurrency (D-2026-0804-2)", () => {
  let pool: pg.Pool;
  let prisma: PrismaClient;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: DB_URL, max: 10 });
    prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    await prisma.$executeRawUnsafe(
      `INSERT INTO "Organization"(id,name,"createdAt","updatedAt")
       VALUES ($1,'MarkPaid Conc',now(),now()) ON CONFLICT (id) DO NOTHING`,
      ORG_ID
    );
  });

  afterAll(async () => {
    // No teardown by design — see the fixtureSeq note above.
    await prisma.$disconnect();
    await pool.end();
  });

  beforeEach(async () => {
    fixtureSeq += 1;
    // Run-scoped so ids stay unique ACROSS runs too — rows are never deleted.
    LOAD_ID = `mpc_load_${RUN_ID}_${fixtureSeq}`;
    FIN_ID = `mpc_fin_${RUN_ID}_${fixtureSeq}`;
    await prisma.$executeRawUnsafe(
      `INSERT INTO "Load"(id,"orgId","customerName",origin,destination,"paymentMethod","updatedAt")
       VALUES ($1,$2,'Conc Broker','Dallas TX','Miami FL','BILL',now())`,
      LOAD_ID,
      ORG_ID
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO "Financials"(id,"orgId","loadId","invoiceStatus","grossRate","driverPay","netProfit")
       VALUES ($1,$2,$3,'Pending',100000,70000,30000)`,
      FIN_ID,
      ORG_ID,
      LOAD_ID
    );
  });



  async function currentRow() {
    const rows = await prisma.$queryRawUnsafe<
      { invoiceStatus: string; paidAmountCents: number | null; paymentReference: string | null }[]
    >(
      `SELECT "invoiceStatus", "paidAmountCents", "paymentReference" FROM "Financials" WHERE id = $1`,
      FIN_ID
    );
    return rows[0];
  }

  /** One booking attempt, in its own transaction, exactly as a route does. */
  function book(amountCents: number, ref: string) {
    return prisma.$transaction(async (tx) =>
      markPaidTx(tx, ORG_ID, {
        financialsId: FIN_ID,
        amountCents,
        paidDate: new Date("2026-07-30T00:00:00Z"),
        paymentReference: ref,
      })
    );
  }

  /**
   * Waits until some backend is BLOCKED waiting for a lock on Financials.
   * Deterministic where a timer is not: it observes the actual wait rather than
   * guessing how long the other transaction needs.
   */
  async function waitForBlockedWriter(timeoutMs = 5000) {
    const started = Date.now();
    for (;;) {
      const rows = await prisma.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted`
      );
      if (rows[0].n > 0) return;
      if (Date.now() - started > timeoutMs) throw new Error("no blocked writer appeared");
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  it("a concurrent booking must not overwrite a reference that is already set", async () => {
    // The interleaving that loses a booking, forced deterministically:
    //   T1 reads (ref empty) -> decides to write its ref -> updates, HOLDS the lock
    //   T2 reads. Without FOR UPDATE this read does NOT block, so it sees the
    //      pre-T1 state, also decides the ref is empty, and blocks on the UPDATE.
    //   T1 commits. T2 resumes and overwrites T1's real remittance reference.
    // fill-only-if-empty is computed from a snapshot that is already stale.
    let releaseT1: () => void = () => {};
    const t1Held = new Promise<void>((resolve) => (releaseT1 = resolve));

    const t1 = prisma.$transaction(async (tx) => {
      const r = await markPaidTx(tx, ORG_ID, {
        financialsId: FIN_ID,
        amountCents: 100000,
        paidDate: new Date("2026-07-30T00:00:00Z"),
        paymentReference: "SUPERPAY-778",
      });
      await t1Held; // hold the row lock open
      return r;
    }, { timeout: 20000 });

    // Give T1 time to take its lock, then start T2 and wait until it is BLOCKED.
    await new Promise((r) => setTimeout(r, 150));
    const t2 = prisma.$transaction(async (tx) =>
      markPaidTx(tx, ORG_ID, {
        financialsId: FIN_ID,
        amountCents: 94000,
        paidDate: new Date("2026-08-02T00:00:00Z"),
        paymentReference: "WEB-OPERATOR",
      }), { timeout: 20000 });

    await waitForBlockedWriter();
    releaseT1();
    await Promise.allSettled([t1, t2]);

    const row = await currentRow();
    // THE DEFECT: without a row lock this is "WEB-OPERATOR" — T1's real
    // remittance reference is gone, and both callers were told they succeeded.
    expect(row.paymentReference).toBe("SUPERPAY-778");
  });

  it("the reported `after` snapshot matches the row that actually exists", async () => {
    const first = await book(100000, "SUPERPAY-778");
    const row = await currentRow();

    expect(first.after.paidAmountCents).toBe(row.paidAmountCents);
    expect(first.after.paymentReference).toBe(row.paymentReference);
    expect(first.after.invoiceStatus).toBe(row.invoiceStatus);
  });

  it("a second booking sees the FIRST booking's reference, so fill-only-if-empty holds", async () => {
    await book(100000, "SUPERPAY-778");
    // Sequential, so there is no race: the guard must observe the live row.
    const second = await book(94000, "WEB-OPERATOR");
    const row = await currentRow();

    // The reference is fill-only-if-empty: the first real ref must survive.
    expect(row.paymentReference).toBe("SUPERPAY-778");
    expect(second.after.paymentReference).toBe("SUPERPAY-778");
  });

  it("refuses to report success when the row disappears mid-transaction", async () => {
    // An exact-CAS/affected-row-count contract must notice a zero-row update
    // rather than returning a synthesized `after` for a row that is not there.
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`DELETE FROM "Financials" WHERE id = $1`, FIN_ID);
        return markPaidTx(tx, ORG_ID, {
          financialsId: FIN_ID,
          amountCents: 100000,
          paidDate: new Date("2026-07-30T00:00:00Z"),
          paymentReference: "GONE",
        });
      })
    ).rejects.toThrow();
  });
});
