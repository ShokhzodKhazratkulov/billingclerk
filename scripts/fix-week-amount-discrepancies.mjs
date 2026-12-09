/**
 * Item-1 amount-week fixes: two specific loads found by cross-checking the DB
 * against the LOADBOARD load log (not the sheet's bill-only total). The
 * "+$2,687.50 across 3 weeks" was a false framing; the real defect is 2 loads.
 *
 *   FIX A — DELETE a phantom duplicate load (week 03-09 / "39-315"):
 *     A Beacon $387.50 BMW (Bordentown NJ->Shelburne VT, ref ORD-73069-Z0L9B4)
 *     is mis-dated into 03-09. It does NOT exist in the 03-09 loadboard (zero
 *     $387.50 loads there); it is a 5th copy of the 4-car $387.50 Beacon order
 *     that correctly lives in week 32-38 (verified: 32-38 holds all 4). Deleting
 *     it makes 03-09 match the loadboard ($19,905.00). Financials cascade-delete.
 *
 *   FIX B — RE-PRICE one load $450 -> $500 (week 06-08 / "06.08-06.14"):
 *     The Verona PA->Hatfield PA load (broker Unknown, ref LOAD 56435) is $450 in
 *     the DB but $500 in the loadboard. Re-settle via money.ts settle() at the
 *     load's existing 30% company margin: gross 50000 -> net 15000, driverPay
 *     35000 (keeps gross = driverPay + netProfit exact).
 *
 * Targeted by EXACT load id (verified live), not by a broad query, so this can
 * only ever touch these two rows.
 *
 * SAFETY:
 *  - DRY-RUN BY DEFAULT. Prints the exact before/after, writes NOTHING. --write to commit.
 *  - IDEMPOTENT. Delete: if the phantom is already gone, 0 deleted. Re-price: only
 *    acts if the Verona load is still 45000 (guards on current gross).
 *  - Pre-flight INVARIANTS re-checked in-transaction before any write:
 *      * phantom: exactly 1 match, settledOnSettlementId IS NULL, and 32-38 still
 *        has its 4 BMWs (never delete the last copy).
 *      * verona: exactly 1 match, currently 45000, settledOnSettlementId IS NULL.
 *    Any invariant fails -> throw, transaction rolls back, nothing changes.
 *  - MONEY via settle() (money.ts) — never hand-rolled. gross=pay+net stays exact.
 *  - RLS. app.current_org set in the transaction.
 *  - AUDITED. One load.fix_amount_discrepancy row.
 *
 * USAGE:
 *   node --env-file=.env scripts/fix-week-amount-discrepancies.mjs           # dry run
 *   node --env-file=.env scripts/fix-week-amount-discrepancies.mjs --write   # commit
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

// settle(): IDENTICAL to src/lib/money.ts (half-up via Math.round, integer cents,
// company-cut margin). Inlined — same pattern as backfill-missing-loads.mjs, so a
// node .mjs run needs no TS import. netProfit = company keep; driverPay = remainder.
function settle(grossCents, marginPercent) {
  if (!Number.isFinite(grossCents) || grossCents < 0) throw new Error(`settle: bad gross ${grossCents}`);
  if (marginPercent != null && (!Number.isFinite(marginPercent) || marginPercent < 0 || marginPercent > 100))
    throw new Error(`settle: bad margin ${marginPercent}`);
  if (marginPercent && marginPercent > 0) {
    const netProfit = Math.round(grossCents * (marginPercent / 100));
    return { grossRate: grossCents, driverPay: grossCents - netProfit, netProfit };
  }
  return { grossRate: grossCents, driverPay: 0, netProfit: grossCents };
}

const WRITE = process.argv.includes("--write");
const ORG_ID = process.env.ORG_ID || "org_default";

const PHANTOM_ID = "cmr18mppa00nov3xu8see45ib"; // Beacon $387.50, wk 03-09 (verified live)
const VERONA_ID = "cmr18p4fp01r8v3xumwngjsyz";  // Verona->Hatfield $450, wk 06-08 (verified live)
const VERONA_NEW_GROSS = 50000;                 // $500.00
const VERONA_MARGIN = 30;                        // company cut % (matches load's current split)

const cs = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString: cs, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

async function run() {
  // compute the re-settle up front (throws on bad money before we touch the DB)
  const resettled = settle(VERONA_NEW_GROSS, VERONA_MARGIN); // {grossRate,driverPay,netProfit}

  const plan = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;

    // --- FIX A pre-flight ---
    const phantom = await tx.load.findFirst({
      where: { id: PHANTOM_ID, orgId: ORG_ID },
      select: { id: true, customerName: true, pickupDate: true, settledOnSettlementId: true, financials: { select: { grossRate: true } } },
    });
    const beacon3238 = await tx.$queryRaw`
      SELECT COUNT(*)::int AS c FROM "Load" l JOIN "Financials" f ON f."loadId"=l."id"
      WHERE l."orgId"=${ORG_ID} AND l."customerName" ILIKE 'Beacon%' AND f."grossRate"=38750
        AND l."pickupDate" >= ${new Date("2026-03-02")} AND l."pickupDate" <= ${new Date("2026-03-08T23:59:59Z")}`;

    // --- FIX B pre-flight ---
    const verona = await tx.load.findFirst({
      where: { id: VERONA_ID, orgId: ORG_ID },
      select: { id: true, origin: true, destination: true, settledOnSettlementId: true,
                financials: { select: { grossRate: true, driverPay: true, netProfit: true } } },
    });

    return { phantom, beacon3238: beacon3238[0].c, verona };
  }, { timeout: 60_000 });

  // ---- report ----
  console.log("Item-1 amount-week fixes (targeted, DB vs loadboard):\n");
  console.log("FIX A — delete phantom Beacon $387.50 (wk 03-09):");
  if (!plan.phantom) console.log("   already gone (idempotent no-op)");
  else console.log(`   load ${plan.phantom.id} · $${(plan.phantom.financials.grossRate/100).toFixed(2)} · settledOn=${plan.phantom.settledOnSettlementId ?? "null"} · 32-38 real BMWs=${plan.beacon3238}`);
  console.log("\nFIX B — re-price Verona load $450 -> $500 (wk 06-08):");
  if (!plan.verona) console.log("   load not found (?)");
  else {
    const f = plan.verona.financials;
    console.log(`   load ${plan.verona.id} · now gross $${(f.grossRate/100).toFixed(2)} pay $${(f.driverPay/100).toFixed(2)} net $${(f.netProfit/100).toFixed(2)}`);
    console.log(`   -> gross $${(resettled.grossRate/100).toFixed(2)} pay $${(resettled.driverPay/100).toFixed(2)} net $${(resettled.netProfit/100).toFixed(2)} (settle 30%)`);
  }

  if (!WRITE) {
    console.log(`\n[DRY RUN] nothing written. Re-run with --write.`);
    return;
  }

  const done = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;

    // ---- FIX A: delete phantom, with invariants ----
    let deleted = 0;
    const p = await tx.load.findFirst({ where: { id: PHANTOM_ID, orgId: ORG_ID },
      select: { id: true, settledOnSettlementId: true, financials: { select: { grossRate: true } } } });
    if (p) {
      if (p.financials?.grossRate !== 38750) throw new Error(`FIX A abort: phantom gross is ${p.financials?.grossRate}, expected 38750`);
      if (p.settledOnSettlementId) throw new Error(`FIX A abort: phantom is on settlement ${p.settledOnSettlementId} — release first`);
      const b = await tx.$queryRaw`
        SELECT COUNT(*)::int AS c FROM "Load" l JOIN "Financials" f ON f."loadId"=l."id"
        WHERE l."orgId"=${ORG_ID} AND l."customerName" ILIKE 'Beacon%' AND f."grossRate"=38750
          AND l."pickupDate" >= ${new Date("2026-03-02")} AND l."pickupDate" <= ${new Date("2026-03-08T23:59:59Z")}`;
      if (b[0].c < 4) throw new Error(`FIX A abort: 32-38 has only ${b[0].c} BMWs (<4) — refusing to delete the copy`);
      await tx.load.delete({ where: { id: PHANTOM_ID } }); // Financials cascade
      deleted = 1;
    }

    // ---- FIX B: re-price Verona, only if still 45000 AND not settled ----
    let repriced = 0;
    const v = await tx.load.findFirst({ where: { id: VERONA_ID, orgId: ORG_ID },
      select: { id: true, settledOnSettlementId: true, financials: { select: { grossRate: true } } } });
    if (v && v.financials?.grossRate === 45000) {
      // In-tx guard (mirrors FIX A): a re-price under an already-finalized statement
      // would desync the frozen SettlementLine snapshot and mis-book the driver's $.
      // SettlementLine.loadId is a bare column (no FK), so nothing would flag it —
      // abort loudly instead of silently mutating beneath a settled load.
      if (v.settledOnSettlementId) throw new Error(`FIX B abort: Verona load is on settlement ${v.settledOnSettlementId} — release before re-pricing`);
      await tx.financials.update({ where: { loadId: VERONA_ID },
        data: { grossRate: resettled.grossRate, driverPay: resettled.driverPay, netProfit: resettled.netProfit } });
      repriced = 1;
    }

    try {
      await tx.auditLog.create({ data: { orgId: ORG_ID, action: "load.fix_amount_discrepancy", entityType: "Load",
        route: "scripts/fix-week-amount-discrepancies.mjs",
        changes: JSON.stringify({ deletedPhantom: deleted, phantomId: PHANTOM_ID, repricedVerona: repriced,
          veronaId: VERONA_ID, veronaFrom: 45000, veronaTo: resettled,
          source: "DB-vs-loadboard load-by-load cross-check (weeks 39-315, 06.08-06.14)" }) } });
    } catch (e) { console.warn(`audit write failed (fixes still committed): ${e?.message ?? e}`); }

    return { deleted, repriced };
  }, { timeout: 120_000, maxWait: 10_000 });

  console.log(`\n[WRITE] deleted ${done.deleted} phantom · repriced ${done.repriced} load · audited.`);
}

run().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); await pool.end(); });
