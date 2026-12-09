/**
 * READ-ONLY analysis: map the Customer-table cleanup needed after the loadboard
 * import. The import created a Customer per distinct customerName string, so the
 * table now carries two classes of junk that split/poison broker AR:
 *
 *   (A) CASE/SPELLING DUPLICATES — the same broker entered two ways
 *       ("Ready" vs "ready", "Carsarrive" vs "CarsArrive", "Syngin" vs "Syyngin").
 *       Each variant is its own Customer, so that broker's AR balance, load
 *       count, and on-time % are silently SPLIT across the variants.
 *
 *   (B) PAYMENT-NOTE NON-BROKERS — a customerName that is actually a payment memo
 *       ("COD", "deposited", "zelled to ...", "got cash", "check 1234") that the
 *       importer mistook for a broker. These should NOT be Customers at all; the
 *       note belongs in Load.additionalNotes and the broker should be blank/Unknown.
 *
 * This script ONLY READS. It writes NOTHING to the database. It runs inside a
 * single $transaction that sets the app.current_org GUC (same mechanism as
 * lib/with-org / backfill-customer-id.mjs) so the rls_app prod role admits it.
 *
 * USAGE (from the project dir so node_modules resolves):
 *   node --env-file=.env scripts/map-customer-cleanup.mjs
 *   node --env-file=.env scripts/map-customer-cleanup.mjs --json   # machine-readable
 *   ORG_ID=org_default  (default; override via env)
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const ORG_ID = process.env.ORG_ID || "org_default";
const JSON_OUT = process.argv.slice(2).includes("--json");

const connectionString = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

/** Normalized dedupe key: lowercase, strip ALL non-alphanumerics (spaces, punct,
 *  "&", ",", "."), so "Cars Arrive" / "CarsArrive" / "cars-arrive" collapse to one
 *  key. NOTE: this is intentionally aggressive for GROUPING candidates; it does
 *  NOT auto-merge — a human confirms each set. It will NOT catch a typo that
 *  changes letters ("Syngin" vs "Syyngin") — those are surfaced by a second
 *  near-miss (edit-distance ≤1 / collapsed-double-letter) pass below. */
function normKey(name) {
  return (name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Collapse runs of a repeated letter to a single letter, for catching the
 *  doubled-letter typo class ("syyngin" -> "syngin", "carrsarrive" -> "carsarive"
 *  wait no — only collapses immediate repeats). Used ONLY to suggest near-miss
 *  groups, never to auto-merge. */
function collapseDoubles(key) {
  return key.replace(/(.)\1+/g, "$1");
}

/** Levenshtein distance, capped early — only used to flag near-miss pairs (≤1)
 *  among the leftover singletons so single-char typos ("syngin"/"syyngin",
 *  "ready"/"raedy") surface even when normKey alone didn't merge them. */
function editDistance(a, b) {
  if (Math.abs(a.length - b.length) > 1) return 99; // can't be ≤1
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

// (B) A customerName is a PAYMENT NOTE, not a broker, if it STARTS WITH a payment
// verb/method, or CONTAINS one of these memo phrases. Tuned to the examples the
// user saw; kept conservative so a real broker like "Cashin Logistics" or
// "Checkmate Transport" (starts with cash/check but is a word) is NOT swept in —
// the start-anchored tokens require a word boundary after them.
const PAYMENT_START =
  /^(cod|deposited|deposit|check|cheque|zelled|zelle|cash|venmo|paid|ach|wire|wired|got\s+cash)\b/i;
const PAYMENT_CONTAINS =
  /(deposited|zelled\s+to|got\s+cash|paid\s+(cash|cod|via)|cod\s+paid|check\s*#?\s*\d|zelle\b)/i;

function isPaymentNote(name) {
  const n = (name || "").trim();
  if (!n) return false;
  return PAYMENT_START.test(n) || PAYMENT_CONTAINS.test(n);
}

/** "Cleanest-cased" tie-breaker among variants of a dup set, when load counts tie.
 *  Prefer a name that is NOT all-lower and NOT all-upper (i.e. Title/Proper case),
 *  then prefer fewer doubled letters (typo heuristic), then the longer name, then
 *  alphabetical for determinism. */
function cleanlinessRank(name) {
  const n = name.trim();
  const isAllLower = n === n.toLowerCase();
  const isAllUpper = n === n.toUpperCase();
  const properish = !isAllLower && !isAllUpper ? 0 : 1; // 0 = nicer
  const doubles = (n.match(/(.)\1/g) || []).length;     // fewer = nicer
  return { properish, doubles };
}

/** Pick which name in a dup set to KEEP: most-loaded wins; ties broken by
 *  cleanliness (proper-case, fewest doubled letters), then longest, then alpha. */
function pickKeep(members) {
  return [...members].sort((a, b) => {
    if (b.loadCount !== a.loadCount) return b.loadCount - a.loadCount;
    const ra = cleanlinessRank(a.name), rb = cleanlinessRank(b.name);
    if (ra.properish !== rb.properish) return ra.properish - rb.properish;
    if (ra.doubles !== rb.doubles) return ra.doubles - rb.doubles;
    if (b.name.length !== a.name.length) return b.name.length - a.name.length;
    return a.name.localeCompare(b.name);
  })[0];
}

async function run() {
  const data = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;

    // (1) ALL customers with their load counts.
    const customers = await tx.customer.findMany({
      where: { orgId: ORG_ID },
      select: { id: true, name: true, _count: { select: { loads: true } } },
      orderBy: { name: "asc" },
    });
    const rows = customers.map((c) => ({ id: c.id, name: c.name, loadCount: c._count.loads }));

    // (A) Group by normalized key → any group with >1 customer is a dup set.
    const byKey = new Map();
    for (const r of rows) {
      const k = normKey(r.name);
      if (!k) continue; // a blank/whitespace name can't be a meaningful broker key
      const g = byKey.get(k) ?? [];
      g.push(r);
      byKey.set(k, g);
    }
    const dupSets = [];
    const merged = new Set(); // customer ids already claimed by a normKey dup set
    for (const [, members] of byKey) {
      if (members.length < 2) continue;
      const keep = pickKeep(members);
      members.forEach((m) => merged.add(m.id));
      dupSets.push({
        keepName: keep.name,
        keepLoadCount: keep.loadCount,
        mergeNames: members.filter((m) => m.id !== keep.id).map((m) => m.name),
        members: members
          .map((m) => ({ name: m.name, loadCount: m.loadCount, keep: m.id === keep.id }))
          .sort((a, b) => b.loadCount - a.loadCount),
        totalLoads: members.reduce((s, m) => s + m.loadCount, 0),
        matchType: "normalized",
      });
    }

    // (A-near) Second pass: among singletons NOT already in a normKey dup set,
    // flag near-miss pairs (collapsed-double-letter equal, OR edit-distance ≤1 on
    // the normalized key). Catches "Syngin"/"Syyngin", "Ready"/"Raedy". These are
    // SUGGESTED (lower confidence) — a human confirms before merging.
    const singletons = rows.filter((r) => normKey(r.name) && !merged.has(r.id));
    const nearPairs = [];
    const pairedNear = new Set();
    for (let i = 0; i < singletons.length; i++) {
      for (let j = i + 1; j < singletons.length; j++) {
        const a = singletons[i], b = singletons[j];
        const ka = normKey(a.name), kb = normKey(b.name);
        const collapseEq = collapseDoubles(ka) === collapseDoubles(kb) && ka !== kb;
        const closeEdit = !collapseEq && editDistance(ka, kb) <= 1 && ka !== kb && Math.min(ka.length, kb.length) >= 4;
        if (collapseEq || closeEdit) {
          const keep = pickKeep([a, b]);
          nearPairs.push({
            keepName: keep.name,
            keepLoadCount: keep.loadCount,
            mergeNames: [a, b].filter((m) => m.id !== keep.id).map((m) => m.name),
            members: [a, b]
              .map((m) => ({ name: m.name, loadCount: m.loadCount, keep: m.id === keep.id }))
              .sort((x, y) => y.loadCount - x.loadCount),
            totalLoads: a.loadCount + b.loadCount,
            matchType: collapseEq ? "doubled-letter" : "edit-distance-1",
          });
          pairedNear.add(a.id); pairedNear.add(b.id);
        }
      }
    }

    // (B) Payment-note non-brokers + their load counts.
    const paymentNoteCustomers = rows
      .filter((r) => isPaymentNote(r.name))
      .map((r) => ({ id: r.id, name: r.name, loadCount: r.loadCount }))
      .sort((a, b) => b.loadCount - a.loadCount);

    // (B-detail) For each payment-note customer's loads: does the load ALREADY
    // carry the COD/method note in additionalNotes? If yes → the note is already
    // captured and the broker can simply be cleared to Unknown. If no → the name
    // string is the ONLY record of that payment fact, so cleanup must MOVE it into
    // additionalNotes before clearing the broker (don't lose the memo).
    const paymentNoteIds = paymentNoteCustomers.map((c) => c.id);
    let paymentLoadAnalysis = [];
    if (paymentNoteIds.length) {
      const pnLoads = await tx.load.findMany({
        where: { orgId: ORG_ID, customerId: { in: paymentNoteIds } },
        select: { id: true, customerId: true, customerName: true, additionalNotes: true },
      });
      const byCust = new Map();
      for (const l of pnLoads) {
        const g = byCust.get(l.customerId) ?? [];
        g.push(l);
        byCust.set(l.customerId, g);
      }
      paymentLoadAnalysis = paymentNoteCustomers.map((c) => {
        const ls = byCust.get(c.id) ?? [];
        // Heuristic "is the payment fact already in additionalNotes": the note
        // text contains the customerName memo, OR an obvious method/COD token.
        const memo = c.name.trim().toLowerCase();
        const noteHasMemo = ls.filter((l) => {
          const an = (l.additionalNotes || "").toLowerCase();
          if (!an) return false;
          return an.includes(memo) || /\b(cod|zelle|venmo|cash|check|ach|wire|deposit)\b/.test(an);
        }).length;
        return {
          name: c.name,
          loadCount: c.loadCount,
          loadsFound: ls.length,
          loadsWithNoteAlreadyInAdditionalNotes: noteHasMemo,
          loadsNeedingNoteMoved: ls.length - noteHasMemo,
        };
      });
    }

    return { rows, dupSets, nearPairs, paymentNoteCustomers, paymentLoadAnalysis };
  }, { timeout: 120_000, maxWait: 10_000 });

  if (JSON_OUT) {
    console.log(JSON.stringify(
      {
        org: ORG_ID,
        totalCustomers: data.rows.length,
        dupSets: data.dupSets.map((d) => ({
          keepName: d.keepName, mergeNames: d.mergeNames,
          loadCounts: Object.fromEntries(d.members.map((m) => [m.name, m.loadCount])),
          totalLoads: d.totalLoads, matchType: d.matchType,
        })),
        nearMissSuggestions: data.nearPairs.map((d) => ({
          keepName: d.keepName, mergeNames: d.mergeNames,
          loadCounts: Object.fromEntries(d.members.map((m) => [m.name, m.loadCount])),
          totalLoads: d.totalLoads, matchType: d.matchType,
        })),
        paymentNoteCustomers: data.paymentNoteCustomers.map((c) => ({ name: c.name, loadCount: c.loadCount })),
        paymentLoadAnalysis: data.paymentLoadAnalysis,
      },
      null, 2,
    ));
    return;
  }

  const { rows, dupSets, nearPairs, paymentNoteCustomers, paymentLoadAnalysis } = data;
  const totalDupVariants = dupSets.reduce((s, d) => s + d.members.length, 0);
  const collapseTo = dupSets.length; // each set collapses to 1 keep

  console.log(`\n================ CUSTOMER CLEANUP MAP · org ${ORG_ID} ================`);
  console.log(`(1) TOTAL CUSTOMERS: ${rows.length}`);
  const totalLoadsAllCustomers = rows.reduce((s, r) => s + r.loadCount, 0);
  console.log(`    total loads linked across all customers: ${totalLoadsAllCustomers}`);
  const zeroLoad = rows.filter((r) => r.loadCount === 0).length;
  console.log(`    customers with 0 loads (orphan candidates): ${zeroLoad}`);

  console.log(`\n----------------------------------------------------------------------`);
  console.log(`(A) CASE/SPELLING DUPLICATE SETS (normalized-key, high confidence)`);
  console.log(`    ${dupSets.length} dup sets covering ${totalDupVariants} customer rows`);
  console.log(`    → collapsing them removes ${totalDupVariants - collapseTo} duplicate Customers`);
  console.log(`----------------------------------------------------------------------`);
  if (!dupSets.length) console.log(`    (none found by normalized key)`);
  dupSets
    .sort((a, b) => b.totalLoads - a.totalLoads)
    .forEach((d, i) => {
      console.log(`\n  [${i + 1}] KEEP "${d.keepName}" (${d.keepLoadCount} loads)  ·  total after merge: ${d.totalLoads} loads`);
      d.members.forEach((m) => {
        console.log(`        ${m.keep ? "✓ KEEP " : "→ merge"} "${m.name}"  (${m.loadCount} loads)`);
      });
    });

  console.log(`\n----------------------------------------------------------------------`);
  console.log(`(A-near) NEAR-MISS SUGGESTIONS (typo / doubled-letter — confirm each)`);
  console.log(`    ${nearPairs.length} suggested pairs`);
  console.log(`----------------------------------------------------------------------`);
  if (!nearPairs.length) console.log(`    (none)`);
  nearPairs
    .sort((a, b) => b.totalLoads - a.totalLoads)
    .forEach((d, i) => {
      console.log(`\n  [${i + 1}] (${d.matchType}) KEEP "${d.keepName}" (${d.keepLoadCount})  ·  total ${d.totalLoads} loads`);
      d.members.forEach((m) => {
        console.log(`        ${m.keep ? "✓ KEEP " : "→ merge"} "${m.name}"  (${m.loadCount} loads)`);
      });
    });

  console.log(`\n----------------------------------------------------------------------`);
  console.log(`(B) PAYMENT-NOTE NON-BROKERS (these should NOT be Customers)`);
  console.log(`    ${paymentNoteCustomers.length} flagged · ${paymentNoteCustomers.reduce((s, c) => s + c.loadCount, 0)} loads attached`);
  console.log(`----------------------------------------------------------------------`);
  if (!paymentNoteCustomers.length) console.log(`    (none matched the payment-note patterns)`);
  paymentNoteCustomers.forEach((c, i) => {
    console.log(`  [${i + 1}] "${c.name}"  (${c.loadCount} loads)`);
  });

  if (paymentLoadAnalysis.length) {
    console.log(`\n  (B) what SHOULD the broker be → blank/Unknown; where does the note go?`);
    paymentLoadAnalysis.forEach((p) => {
      console.log(`    "${p.name}" — ${p.loadsFound} loads: ${p.loadsWithNoteAlreadyInAdditionalNotes} already have the method in additionalNotes, ${p.loadsNeedingNoteMoved} need the note MOVED there first`);
    });
  }

  // ---- Recommended cleanup plan ----
  const totalPaymentLoads = paymentNoteCustomers.reduce((s, c) => s + c.loadCount, 0);
  const totalNeedMove = paymentLoadAnalysis.reduce((s, p) => s + p.loadsNeedingNoteMoved, 0);
  console.log(`\n======================= RECOMMENDED CLEANUP PLAN =======================`);
  console.log(`STEP 1 — Merge case/spelling duplicates (A): ${dupSets.length} sets.`);
  console.log(`         For each set, repoint every merge-variant's loads to the KEEP`);
  console.log(`         Customer (UPDATE Load.customerId + denormalized customerName),`);
  console.log(`         then delete the now-empty variant rows. Removes ${totalDupVariants - collapseTo} dup customers.`);
  console.log(`         Use @@unique([orgId,name]) KEEP row as the survivor.`);
  console.log(`STEP 2 — Review ${nearPairs.length} near-miss suggestions; confirm real typos, then`);
  console.log(`         merge the same way. Skip any false positive (distinct brokers).`);
  console.log(`STEP 3 — Payment-note non-brokers (B): ${paymentNoteCustomers.length} customers, ${totalPaymentLoads} loads.`);
  console.log(`         a) For the ${totalNeedMove} loads whose method is NOT yet in additionalNotes,`);
  console.log(`            PREPEND the name memo (e.g. "COD", "zelled to X") into Load.additionalNotes.`);
  console.log(`         b) Clear the broker: set customerId = NULL and customerName = "" (Unknown)`);
  console.log(`            on those loads (so AR no longer attributes revenue to a payment memo).`);
  console.log(`         c) Delete the ${paymentNoteCustomers.length} payment-note Customer rows (0 loads after step b).`);
  console.log(`STEP 4 — Optionally delete the ${rows.filter((r) => r.loadCount === 0).length} zero-load orphan customers`);
  console.log(`         (after steps 1-3, the count may differ — re-run this script to confirm).`);
  console.log(`ALL STEPS: run inside one $transaction with the app.current_org GUC set,`);
  console.log(`         dry-run first, write an AuditLog row, and re-run this mapper after`);
  console.log(`         to verify the table is clean. THIS script changed nothing.`);
  console.log(`========================================================================\n`);
}

run()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(async () => { await prisma.$disconnect(); await pool.end(); });
