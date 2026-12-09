import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";
import { randomUUID } from "node:crypto";

/**
 * THE DATABASE'S OWN GUARDS on the dunning ledger — real Postgres only.
 *
 * These two CHECK constraints are invisible to `tsc`, invisible to a fake tx, and
 * invisible to every unit test in this tree. They exist because the column's own
 * comment used to say "validated app-side" and the app-side validation is exactly
 * what was wrong (C-1). A future writer that reproduces the R2 defect must get a
 * Postgres error, not a silent lie.
 *
 * FIXTURE DISCIPLINE (mandatory in every *.db.test.ts here): P6 money triggers
 * block teardown, so NOTHING is ever deleted. Each run mints its own scope and
 * every assertion is scoped to it — a bare `findMany({})` would see every prior
 * run's residue and turn a real regression into a green test.
 */
const URL = process.env.DATABASE_URL;
const RUN = `r2de-${process.pid}-${Date.now()}-${randomUUID().slice(0, 8)}`;
const ORG_ID = `org-${RUN}`;
const CUSTOMER_ID = `cust-${RUN}`;
const LOAD_ID = `load-${RUN}`;
const FIN_ID = `fin-${RUN}`;

let pool: pg.Pool;

async function seed(): Promise<void> {
  await pool.query(
    `INSERT INTO "Organization" ("id","name","createdAt","updatedAt")
     VALUES ($1,$2,now(),now())`,
    [ORG_ID, `R2 DunningEvent ${RUN}`]
  );
  await pool.query(
    `INSERT INTO "Customer" ("id","orgId","name","createdAt","updatedAt")
     VALUES ($1,$2,$3,now(),now())`,
    [CUSTOMER_ID, ORG_ID, `Broker ${RUN}`]
  );
  // The P6 mirror triggers materialise an Order from a Load insert, so the Load
  // must carry every column the Order requires.
  await pool.query(
    `INSERT INTO "Load"
       ("id","orgId","customerId","loadNumber","customerName","origin","destination",
        "status","createdAt","updatedAt")
     VALUES ($1,$2,$3,$4,$5,'Origin City, ST','Dest City, ST','Delivered',now(),now())`,
    [LOAD_ID, ORG_ID, CUSTOMER_ID, `L-${RUN}`, `Broker ${RUN}`]
  );
  await pool.query(
    `INSERT INTO "Financials"
       ("id","orgId","loadId","grossRate","driverPay","netProfit","invoiceStatus")
     VALUES ($1,$2,$3,0,0,0,'Overdue')`,
    [FIN_ID, ORG_ID, LOAD_ID]
  );
}

/** Insert one DunningEvent. Resolves on success, rejects with the PG error. */
function insertEvent(over: Record<string, unknown> = {}): Promise<unknown> {
  const row = {
    id: `de-${RUN}-${randomUUID().slice(0, 8)}`,
    channel: "email",
    outcome: "accepted",
    gmailMessageId: "gm_1",
    gmailThreadId: "gt_1",
    ...over,
  };
  return pool.query(
    `INSERT INTO "DunningEvent"
       ("id","orgId","financialsId","customerId","level","channel","outcome",
        "gmailMessageId","gmailThreadId","sentAt")
     VALUES ($1,$2,$3,$4,1,$5,$6,$7,$8,now())`,
    [
      row.id,
      ORG_ID,
      FIN_ID,
      CUSTOMER_ID,
      row.channel,
      row.outcome,
      row.gmailMessageId,
      row.gmailThreadId,
    ]
  );
}

describe.skipIf(!URL)("DunningEvent — the database's own guards", () => {
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL, max: 4 });
    // The local probe role is NOBYPASSRLS (deliberately — it is the role the app
    // actually runs as), so every connection must carry the tenant GUC or the
    // policy rejects the write. Setting it on connect gives every pooled
    // connection the same tenant, which is what `withOrg` does in production.
    pool.on("connect", (client) => {
      void client.query(`SET app.current_org = '${ORG_ID}'`);
    });
    await seed();
  });
  afterAll(async () => {
    // NEVER delete: P6 money triggers block teardown. The run-scoped ids mean
    // this run's residue can never collide with another run's.
    await pool?.end();
  });

  it("T13 — REJECTS outcome='accepted' on channel='email' with a NULL gmailMessageId", async () => {
    await expect(insertEvent({ gmailMessageId: null })).rejects.toThrow(
      /DunningEvent_accepted_evidence_check/
    );
  });

  it("T13b — REJECTS it with a NULL gmailThreadId too (both ids are required)", async () => {
    await expect(insertEvent({ gmailThreadId: null })).rejects.toThrow(
      /DunningEvent_accepted_evidence_check/
    );
  });

  it("ACCEPTS an accepted row carrying BOTH provider ids — proving the constraint discriminates", async () => {
    await expect(insertEvent()).resolves.toBeDefined();
  });

  it("the evidence rule is scoped to channel='email' — a level-4 call-note is unaffected", async () => {
    // `recorded` on telegram-digest never has provider ids and never should.
    await expect(
      insertEvent({
        channel: "telegram-digest",
        outcome: "recorded",
        gmailMessageId: null,
        gmailThreadId: null,
      })
    ).resolves.toBeDefined();
  });

  it("a NON-accepted outcome may carry null ids", async () => {
    for (const outcome of ["unknown", "failed", "not-sent"]) {
      await expect(
        insertEvent({ outcome, gmailMessageId: null, gmailThreadId: null })
      ).resolves.toBeDefined();
    }
  });

  it("T14 — REJECTS the RETIRED vocabulary: 'sent' and 'bounced'", async () => {
    // "sent" asserted a delivery fact the system never observed; "bounced"
    // promised a DSN signal no handler ever existed for. Re-adding either needs a
    // migration AND a real provider signal.
    for (const dead of ["sent", "bounced", "delivered", "Accepted", ""]) {
      await expect(
        insertEvent({ outcome: dead, gmailMessageId: null, gmailThreadId: null })
      ).rejects.toThrow(/DunningEvent_outcome_check/);
    }
  });

  it("ACCEPTS every one of the seven live vocabulary values", async () => {
    const live = [
      ["accepted", "email"],
      ["unknown", "email"],
      ["failed", "email"],
      ["not-sent", "email"],
      ["skipped-no-email", "email"],
      ["skipped-untrusted-email", "email"],
      ["recorded", "telegram-digest"],
    ] as const;
    for (const [outcome, channel] of live) {
      const ids =
        outcome === "accepted"
          ? { gmailMessageId: "gm_ok", gmailThreadId: "gt_ok" }
          : { gmailMessageId: null, gmailThreadId: null };
      await expect(insertEvent({ outcome, channel, ...ids })).resolves.toBeDefined();
    }
  });

  it("T28 — Postgres itself discriminates on the repair's WHERE terms (a REPLICA, not the lock)", async () => {
    /**
     * READ THIS BEFORE TRUSTING IT. The SQL below is a HAND-COPY of the
     * production repair, not the production repair. Measured: deleting `sendId`
     * from the real statement left this test — and 1,193 others — green. A
     * replica proves what Postgres does with those terms; it can prove NOTHING
     * about the statement that actually runs.
     *
     * BLOCKER 2's real regression lock is `execute-repair.db.test.ts`, which
     * drives `executeAction` into the `!recorded && providerEvidence` arm
     * against this same database and has a negative control on each safety term
     * of `lost-race-repair.ts`. What survives here is the DATABASE-behaviour
     * half: that the positive outcome set and the sendId term genuinely
     * discriminate at the engine (demonstrated by removing each below and
     * watching the wrong rows change).
     */
    const mySendId = `send-${RUN}-mine`;
    const siblingSendId = `send-${RUN}-sibling`;
    const mk = async (sendId: string, outcome: string, channel = "email") => {
      const id = `de-${RUN}-${randomUUID().slice(0, 8)}`;
      await pool.query(
        `INSERT INTO "DunningEvent"
           ("id","orgId","financialsId","customerId","level","channel","outcome","sendId","sentAt")
         VALUES ($1,$2,$3,$4,1,$5,$6,$7,now())`,
        [id, ORG_ID, FIN_ID, CUSTOMER_ID, channel, outcome, sendId]
      );
      return id;
    };

    const raced = await mk(mySendId, "unknown");
    const racedNotSent = await mk(mySendId, "not-sent");
    const myFailed = await mk(mySendId, "failed"); // NC (a) target
    const sibling = await mk(siblingSendId, "unknown"); // NC (b) target
    const callNote = await mk(mySendId, "recorded", "telegram-digest");

    // The production statement, verbatim in shape.
    const repaired = await pool.query(
      `UPDATE "DunningEvent"
          SET "outcome" = 'accepted',
              "sendAttemptId" = $1,
              "gmailMessageId" = $2,
              "gmailThreadId" = $3
        WHERE "orgId" = $4
          AND "sendId" = $5
          AND "channel" = 'email'
          AND "outcome" IN ('unknown','not-sent')
          AND "gmailMessageId" IS NULL
          AND "gmailThreadId" IS NULL`,
      ["att_repair", "gm_repair", "gt_repair", ORG_ID, mySendId]
    );
    expect(repaired.rowCount).toBe(2);

    const outcomeOf = async (id: string) =>
      (await pool.query(`SELECT "outcome","gmailMessageId" FROM "DunningEvent" WHERE "id" = $1`, [id]))
        .rows[0];

    // Upgraded, with the PROVIDER's ids (never derived).
    expect(await outcomeOf(raced)).toEqual({ outcome: "accepted", gmailMessageId: "gm_repair" });
    expect(await outcomeOf(racedNotSent)).toEqual({ outcome: "accepted", gmailMessageId: "gm_repair" });
    // Term 4 — a positive set: a KNOWN failure is never overwritten.
    expect((await outcomeOf(myFailed)).outcome).toBe("failed");
    // Term 2 — the pinned sendId: a sibling action's rows are unreachable.
    expect((await outcomeOf(sibling)).outcome).toBe("unknown");
    // Term 3 — a telegram-digest call-note can never be promoted to `accepted`.
    expect((await outcomeOf(callNote)).outcome).toBe("recorded");

    // IDEMPOTENT under retry (term 5): a row already carrying ids is not touched.
    const again = await pool.query(
      `UPDATE "DunningEvent"
          SET "outcome" = 'accepted'
        WHERE "orgId" = $1 AND "sendId" = $2 AND "channel" = 'email'
          AND "outcome" IN ('unknown','not-sent')
          AND "gmailMessageId" IS NULL AND "gmailThreadId" IS NULL`,
      [ORG_ID, mySendId]
    );
    expect(again.rowCount).toBe(0);

    // ── NC (a): the SAME statement without the outcome set overwrites `failed`.
    const ncA = await pool.query(
      `UPDATE "DunningEvent" SET "outcome" = 'accepted',
              "gmailMessageId" = 'nc', "gmailThreadId" = 'nc'
        WHERE "orgId" = $1 AND "sendId" = $2 AND "channel" = 'email'
          AND "id" = $3`,
      [ORG_ID, mySendId, myFailed]
    );
    expect(ncA.rowCount).toBe(1);
    expect((await outcomeOf(myFailed)).outcome).toBe("accepted"); // the defect, demonstrated

    // ── NC (b): the SAME statement without the sendId reaches the sibling.
    const ncB = await pool.query(
      `UPDATE "DunningEvent" SET "outcome" = 'accepted',
              "gmailMessageId" = 'nc', "gmailThreadId" = 'nc'
        WHERE "orgId" = $1 AND "channel" = 'email'
          AND "outcome" IN ('unknown','not-sent')
          AND "gmailMessageId" IS NULL AND "gmailThreadId" IS NULL`,
      [ORG_ID]
    );
    expect(ncB.rowCount).toBeGreaterThanOrEqual(1);
    expect((await outcomeOf(sibling)).outcome).toBe("accepted"); // the defect, demonstrated
  });
});
