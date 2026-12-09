import { describe, it, expect, beforeAll, afterAll } from "vitest";
import prisma from "../db";
import { repriceInboxItems } from "./reprice";
import {
  HAS_DB,
  createOrg,
  dropOrg,
  seedEvidence,
  seedInvoice,
  seedItems,
} from "./pricing.db.fixture";

/**
 * THE §1.3 GATE, AGAINST A REAL DATABASE.
 *
 * The revised plan calls exposure repricing touching `version` "the riskiest
 * line in the whole program": `version` is the CAS token every open decision on
 * the owner's screen holds, so a background reprice that bumps it 409s all of
 * them. The prescribed gate is literal — "reprice 500 items, assert
 * `max(version)` unchanged" — and this file runs it, plus the stronger claim the
 * plan implies: EVERY `sourceFingerprint` is byte-identical before and after,
 * because `version` only moves when the fingerprint does, so a fingerprint that
 * drifted would make the version assertion vacuously true tomorrow.
 *
 * It also proves the two things the version test alone would not:
 *  - the 500 rows were ACTUALLY WRITTEN (`exposureAt` moved on all of them), so
 *    "version unchanged" is a measurement and not an artefact of a no-op run;
 *  - the hand-written CHECK `("exposureCents" IS NULL) = ("exposureBand" = 1)`
 *    holds for every row afterwards — a materialised band that disagrees with
 *    the money it summarises puts an UNPRICED card at the top of a money-ranked
 *    queue and nothing else notices.
 *
 * DEFECT_LOG C-20: every claim here is an execution against Postgres, never a
 * reading of the schema file.
 */

const RUN = `inboxr4rp_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const ORG = `${RUN}o`;

const EVIDENCE_ITEMS = 125;
const INVOICE_ITEMS = 125;
const LOAD_ITEMS = 125;
const UNPRICED_ITEMS = 125;
const TOTAL = EVIDENCE_ITEMS + INVOICE_ITEMS + LOAD_ITEMS + UNPRICED_ITEMS;

/** Distinct per index so a mis-keyed join shows up as a wrong NUMBER, not as a
 *  coincidentally-correct one. */
const evidenceCents = (i: number) => 100_00 + i;
const invoiceGross = (i: number) => 500_00 + i;
const invoicePaid = (i: number) => 200_00 + i;
const loadGross = (i: number) => 900_00 + i;

beforeAll(async () => {
  if (!HAS_DB) return;
  await createOrg(ORG, `Inbox R4 reprice ${ORG}`);

  const specs: { id: string; over?: Record<string, unknown> }[] = [];

  for (let i = 0; i < EVIDENCE_ITEMS; i++) {
    const evidenceId = `${RUN}_ev_${i}`;
    await seedEvidence(ORG, evidenceId, evidenceCents(i));
    specs.push({ id: `${RUN}_i_ev_${pad(i)}`, over: { evidenceId, sourceAgent: "recon" } });
  }
  for (let i = 0; i < INVOICE_ITEMS; i++) {
    const financialsId = `${RUN}_fin_${i}`;
    await seedInvoice(ORG, {
      loadId: `${RUN}_ld_${i}`,
      financialsId,
      grossRate: invoiceGross(i),
      paidAmountCents: invoicePaid(i),
    });
    specs.push({ id: `${RUN}_i_in_${pad(i)}`, over: { financialsId, sourceAgent: "ar" } });
  }
  for (let i = 0; i < LOAD_ITEMS; i++) {
    const loadId = `${RUN}_ldonly_${i}`;
    await seedInvoice(ORG, {
      loadId,
      financialsId: `${RUN}_finonly_${i}`,
      grossRate: loadGross(i),
      // UNKNOWN, not zero — the "never paid, so we do not know what was
      // received" case that must price at face value with basis "estimate".
      paidAmountCents: null,
    });
    specs.push({ id: `${RUN}_i_ld_${pad(i)}`, over: { loadId, sourceAgent: "verify" } });
  }
  for (let i = 0; i < UNPRICED_ITEMS; i++) {
    specs.push({ id: `${RUN}_i_un_${pad(i)}`, over: { sourceAgent: "watch" } });
  }

  await seedItems(ORG, specs);
}, 240_000);

afterAll(async () => {
  if (!HAS_DB) return;
  await dropOrg(ORG);
});

function pad(i: number): string {
  return String(i).padStart(4, "0");
}

describe.skipIf(!HAS_DB)("repriceInboxItems — the §1.3 CAS-discipline gate", () => {
  it("reprices 500 items without moving version or sourceFingerprint on any of them", async () => {
    const before = await prisma.inboxItem.findMany({
      where: { orgId: ORG },
      select: { id: true, version: true, sourceFingerprint: true, exposureAt: true },
      orderBy: { id: "asc" },
    });
    expect(before).toHaveLength(TOTAL);
    // Every seeded row starts at the column default and has never been priced.
    expect(Math.max(...before.map((r) => r.version))).toBe(1);
    expect(before.every((r) => r.exposureAt === null)).toBe(true);

    const stamp = new Date("2026-08-18T12:00:00.000Z");
    const result = await repriceInboxItems(ORG, { batchSize: 100, now: stamp });

    expect(result.scanned).toBe(TOTAL);
    expect(result.batches).toBe(5);
    expect(result.priced).toBe(EVIDENCE_ITEMS + INVOICE_ITEMS + LOAD_ITEMS);
    expect(result.unpriced).toBe(UNPRICED_ITEMS);
    // MEASURED, and deliberately NOT `TOTAL`: the 125 unpriced rows were already
    // sitting on the column DEFAULTS (`exposureCents` NULL / band 1 / basis
    // "none"), so their figure did not differ even though they were written. The
    // 375 that DID differ are the priced ones. `changed` is a diagnostic; the
    // proof that all 500 rows were written is `exposureAt` below.
    expect(result.changed).toBe(EVIDENCE_ITEMS + INVOICE_ITEMS + LOAD_ITEMS);

    const after = await prisma.inboxItem.findMany({
      where: { orgId: ORG },
      select: { id: true, version: true, sourceFingerprint: true, exposureAt: true },
      orderBy: { id: "asc" },
    });

    // THE GATE, in the plan's own words.
    expect(Math.max(...after.map((r) => r.version))).toBe(1);
    // ...and the stronger claim: not one fingerprint byte moved, so `version`
    // has nothing it COULD legitimately have been bumped by.
    expect(after.map((r) => `${r.id}|${r.version}|${r.sourceFingerprint}`)).toEqual(
      before.map((r) => `${r.id}|${r.version}|${r.sourceFingerprint}`)
    );
    // The proof that all 500 UPDATEs really executed.
    expect(after.every((r) => r.exposureAt?.toISOString() === stamp.toISOString())).toBe(true);
  }, 240_000);

  it("prices each basis from the right source, and prices UNKNOWN as NULL rather than 0", async () => {
    const evidence = await one(`${RUN}_i_ev_0000`);
    expect(evidence.exposureBasis).toBe("evidence");
    expect(evidence.exposureCents).toBe(evidenceCents(0));
    expect(evidence.exposureBand).toBe(0);

    const invoice = await one(`${RUN}_i_in_0007`);
    expect(invoice.exposureBasis).toBe("invoice");
    // The contract's literal definition: grossRate − paidAmountCents.
    expect(invoice.exposureCents).toBe(invoiceGross(7) - invoicePaid(7));

    const viaLoad = await one(`${RUN}_i_ld_0011`);
    // paidAmountCents IS NULL = unknown. Face value, and the basis SAYS it was
    // an assumption rather than a measured subtraction.
    expect(viaLoad.exposureBasis).toBe("estimate");
    expect(viaLoad.exposureCents).toBe(loadGross(11));

    const unpriced = await one(`${RUN}_i_un_0003`);
    // THE C-5 LINE. Not 0.
    expect(unpriced.exposureCents).toBeNull();
    expect(unpriced.exposureBand).toBe(1);
    expect(unpriced.exposureBasis).toBe("none");
  });

  it("leaves every row satisfying the hand-written band/cents CHECK", async () => {
    const incoherent = await prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM "InboxItem"
       WHERE "orgId" = ${ORG}
         AND (("exposureCents" IS NULL) <> ("exposureBand" = 1))`;
    expect(Number(incoherent[0].n)).toBe(0);
  });

  it("is idempotent: a second run writes the same figures and still moves nothing else", async () => {
    const second = await repriceInboxItems(ORG, { batchSize: 100 });
    expect(second.scanned).toBe(TOTAL);
    // Nothing DIFFERED this time — the figures were already correct — yet every
    // row was still written (see the module header's reason).
    expect(second.changed).toBe(0);

    const versions = await prisma.inboxItem.findMany({
      where: { orgId: ORG },
      select: { version: true },
    });
    expect(Math.max(...versions.map((r) => r.version))).toBe(1);
  }, 240_000);
});

async function one(id: string) {
  const row = await prisma.inboxItem.findUniqueOrThrow({
    where: { id },
    select: { exposureCents: true, exposureBand: true, exposureBasis: true },
  });
  return row;
}
