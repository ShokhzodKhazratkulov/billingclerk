/**
 * One-time post-import cleanup of the loadboard data. Three fixes, all dry-run by
 * default (--write commits), RLS/GUC-scoped, audited:
 *
 *  (1) MERGE case-duplicate brokers — "Ready"/"ready", "Carsarrive"/"CarsArrive"
 *      etc are the SAME broker in separate Customer rows (the upsert is case-
 *      sensitive). mergeKey collapses CASE + punctuation only, NOT misspellings
 *      (doubled-letter typos like Syngin/Syyngin are merged by the follow-up
 *      cleanup-loadboard-typos.mjs from a hand-confirmed list — fuzzy auto-merge
 *      would wrongly fuse distinct brokers like SYNC/SYCN). Repoint each variant's
 *      loads to the
 *      cleanest KEEP row (updating BOTH customerId AND the denormalized customerName),
 *      then delete the emptied variant. Keep = most-loaded; tie → best-cased.
 *  (2) DE-JUNK payment-note "brokers" — "COD", "Zelled to Joe", "Deposited", "Check
 *      deposited"… are payment memos, not brokers. The method is ALREADY in each
 *      load's additionalNotes ("COD via … · ref …"), so just blank the broker
 *      (customerId=null, customerName="") on those loads + delete the memo Customers.
 *  (3) NORMALIZE origin/destination formatting — title-case city, comma+space before
 *      the 2-letter state, collapse whitespace. NEVER invents spelling (Shinnston,
 *      Windor stay). Applies to lb_ loads only.
 *
 * USAGE: node --env-file=.env scripts/cleanup-loadboard-data.mjs           # dry run
 *        node --env-file=.env scripts/cleanup-loadboard-data.mjs --write   # commit
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const WRITE = process.argv.slice(2).includes("--write");
const ORG_ID = process.env.ORG_ID || "org_default";
const cs = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString: cs, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

// ── helpers ──
// merge key: case-insensitive, punctuation/space-insensitive (so "CarsArrive" ==
// "carsarrive" == "Cars Arrive"). Deliberately does NOT strip company suffixes
// (we only want EXACT-same-broker variants, not "X Transport" == "X").
const mergeKey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "").trim();

// payment-note detector: a "broker" name that's actually a payment memo.
const isPaymentNote = (s) => {
  const t = String(s || "").toLowerCase().trim();
  return /^(cod|deposited|check|zelled|cash|venmo|zelle|paid|ach)\b/.test(t)
    || /\b(deposited|zelled to|got cash|took it)\b/.test(t)
    || t === "cod";
};

// origin/dest normalizer — formatting only, never spelling.
const US_STATES = new Set("AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC".split(" "));
function titleCaseWord(w) {
  return w.replace(/[A-Za-z]+/g, (m) => m.charAt(0).toUpperCase() + m.slice(1).toLowerCase());
}
function normalizeGeo(s) {
  let v = String(s || "").replace(/\s+/g, " ").trim();
  if (!v || v === "Unknown") return v;
  // pull a trailing 2-letter state token (with or without a comma).
  const m = v.match(/^(.*?)[\s,]+([A-Za-z]{2})$/);
  if (!m || !US_STATES.has(m[2].toUpperCase())) {
    // no clean trailing state → just title-case, leave as-is
    return v.split(" ").map(titleCaseWord).join(" ");
  }
  const city = m[1].replace(/,\s*$/, "").trim().split(" ").map(titleCaseWord).join(" ");
  return `${city}, ${m[2].toUpperCase()}`;
}

async function run() {
  const r = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;

    const customers = await tx.customer.findMany({ where: { orgId: ORG_ID }, select: { id: true, name: true, _count: { select: { loads: true } } } });

    // ── (2) payment-note customers ──
    const paymentNotes = customers.filter((c) => isPaymentNote(c.name));
    const paymentNoteIds = new Set(paymentNotes.map((c) => c.id));

    // ── (1) dup sets (exclude payment-notes — they're handled by (2)) ──
    const byKey = new Map();
    for (const c of customers) {
      if (paymentNoteIds.has(c.id)) continue;
      const k = mergeKey(c.name);
      if (!k) continue;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(c);
    }
    const dupSets = [...byKey.values()].filter((set) => set.length > 1).map((set) => {
      // keep = most loads, then the best-cased (has an uppercase letter, shorter).
      const keep = [...set].sort((a, b) => b._count.loads - a._count.loads || (/[A-Z]/.test(b.name) ? 1 : 0) - (/[A-Z]/.test(a.name) ? 1 : 0))[0];
      return { keep, merge: set.filter((c) => c.id !== keep.id) };
    });

    // ── report ──
    console.log(`\nCustomers: ${customers.length}`);
    console.log(`(1) dup sets: ${dupSets.length} → merging removes ${dupSets.reduce((n, s) => n + s.merge.length, 0)} duplicate Customers`);
    for (const s of dupSets.slice(0, 12)) console.log(`    keep "${s.keep.name}"(${s.keep._count.loads}) ← ${s.merge.map((m) => `"${m.name}"(${m._count.loads})`).join(", ")}`);
    console.log(`(2) payment-note "brokers": ${paymentNotes.length} (${paymentNotes.reduce((n, c) => n + c._count.loads, 0)} loads) → delete + blank broker`);
    console.log(`    e.g. ${paymentNotes.slice(0, 8).map((c) => `"${c.name}"(${c._count.loads})`).join(", ")}`);

    // ── (3) geo normalize: how many lb_ loads change? ──
    const lbLoads = await tx.load.findMany({ where: { orgId: ORG_ID, contentHash: { startsWith: "lb_" } }, select: { id: true, origin: true, destination: true } });
    const geoChanges = lbLoads.map((l) => ({ id: l.id, o: normalizeGeo(l.origin), d: normalizeGeo(l.destination), oo: l.origin, od: l.destination })).filter((x) => x.o !== x.oo || x.d !== x.od);
    console.log(`(3) origin/dest normalize: ${geoChanges.length}/${lbLoads.length} loads change formatting`);
    for (const g of geoChanges.slice(0, 6)) console.log(`    "${g.oo}"→"${g.o}"  |  "${g.od}"→"${g.d}"`);

    if (!WRITE) { console.log(`\n[DRY RUN] nothing written. Re-run with --write.`); return { dryRun: true }; }

    // ── WRITE (1) merge dups ──
    let mergedLoads = 0, deletedCustomers = 0;
    for (const s of dupSets) {
      for (const m of s.merge) {
        const u = await tx.load.updateMany({ where: { orgId: ORG_ID, customerId: m.id }, data: { customerId: s.keep.id, customerName: s.keep.name } });
        mergedLoads += u.count;
        await tx.customer.deleteMany({ where: { id: m.id, orgId: ORG_ID } });
        deletedCustomers += 1;
      }
    }
    // ── WRITE (2) blank payment-note brokers + delete the memo customers ──
    let blanked = 0;
    for (const c of paymentNotes) {
      const u = await tx.load.updateMany({ where: { orgId: ORG_ID, customerId: c.id }, data: { customerId: null, customerName: "" } });
      blanked += u.count;
      await tx.customer.deleteMany({ where: { id: c.id, orgId: ORG_ID } });
      deletedCustomers += 1;
    }
    // ── WRITE (3) geo normalize ──
    let geoFixed = 0;
    for (const g of geoChanges) {
      await tx.load.update({ where: { id: g.id }, data: { origin: g.o, destination: g.d } });
      geoFixed += 1;
    }

    await tx.auditLog.create({ data: { orgId: ORG_ID, action: "load.cleanup_postimport", entityType: "Load", route: "scripts/cleanup-loadboard-data.mjs", changes: JSON.stringify({ mergedLoads, deletedCustomers, blankedBrokerLoads: blanked, geoFixed }) } });
    return { dryRun: false, mergedLoads, deletedCustomers, blanked, geoFixed };
  }, { timeout: 180_000, maxWait: 10_000 });

  if (!r.dryRun) console.log(`\n[WRITE] merged ${r.mergedLoads} loads · deleted ${r.deletedCustomers} customers · blanked ${r.blanked} payment-note-broker loads · normalized ${r.geoFixed} origin/dest · audited.`);
}

run().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); await pool.end(); });
