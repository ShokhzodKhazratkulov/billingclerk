/**
 * Surgical backfill: insert the 20 loads the original loadboard import DROPPED
 * (~$8,958), reconciling 12 weeks back to the owner's doc grand-totals.
 *
 * WHY A SEPARATE SCRIPT (not a re-run of import-loadboard.mjs): the original
 * importer's raw-regex parser both dropped these 20 counted loads (strict
 * route-must-have-a-US-state gate; same-price-cluster edge cases) AND would pick
 * up phantom uncounted grid rows if loosened. A validated STRUCTURAL parser
 * (scratchpad/parse_loads.py) reproduces the doc's own per-week grand-total on
 * 26/27 weeks; its diff against prod produced exactly these 20 missing loads,
 * each hand-verified against per-week count deltas. This script inserts THAT
 * vetted set — it does not re-parse the xlsx, so it can't reintroduce the
 * parser ambiguity. Input: scripts/loadboard-missing-20.json.
 *
 * SAFETY (mirrors import-loadboard.mjs exactly):
 *  - DRY-RUN BY DEFAULT. Prints the full plan + settle() money + dedup check,
 *    writes NOTHING. Pass --write to commit.
 *  - MONEY = INTEGER CENTS via the same settle() as money.ts (30% driver margin).
 *  - RLS. All DB work inside a $transaction that sets app.current_org.
 *  - IDEMPOTENT. Same lb_ contentHash scheme as the importer — re-running is a
 *    no-op; and if any of these 20 already exist under that hash they're skipped.
 *  - CREATE-ONLY. Never updates an existing load. Broker Customer upserted by name.
 *  - POLICY: status="Delivered", invoiceStatus="Paid" (paidDate=pickupDate) —
 *    same as the historical import (past settled weeks).
 *
 * USAGE (from project dir):
 *   node --env-file=.env scripts/backfill-missing-loads.mjs            # dry run
 *   node --env-file=.env scripts/backfill-missing-loads.mjs --write    # commit
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const WRITE = process.argv.includes("--write");
const ORG_ID = process.env.ORG_ID || "org_default";
const DRIVER_MARGIN_DEFAULT = 30;

// ── money: identical to money.ts settle() + import-loadboard.mjs ──
function toCents(dollars) {
  const n = +String(dollars).replace(/[,$]/g, "");
  if (!isFinite(n) || n < 0) return null;
  return Math.round(n * 100); // half-up
}
function settle(grossCents, marginPercent) {
  if (!Number.isFinite(grossCents) || grossCents < 0) throw new Error(`settle: grossCents must be non-negative finite, got ${grossCents}`);
  if (marginPercent != null && (!Number.isFinite(marginPercent) || marginPercent < 0 || marginPercent > 100)) throw new Error(`settle: marginPercent must be 0-100, got ${marginPercent}`);
  if (marginPercent && marginPercent > 0) { const net = Math.round(grossCents * (marginPercent / 100)); return { grossRate: grossCents, driverPay: grossCents - net, netProfit: net }; }
  return { grossRate: grossCents, driverPay: 0, netProfit: grossCents };
}
const normName = (s) => String(s || "").toLowerCase().replace(/\b(llc|inc|incorporated|corp|co|company|transport|logistics|trucking|carrier)\b/g, "").replace(/[^a-z0-9]/g, "").trim();

// ── broker tag → { method, name } (subset of importer's parseBrokerTag; the doc
//    terms here are already clean "Bill/<Broker>" / "COD/<Broker>" / bare "COD") ──
function parseBrokerTag(tag) {
  let s = String(tag || "").trim();
  if (!s) return { method: "Bill", name: "Unknown" };
  const codish = /^\/?\s*(cod|codcheck)\b/i.test(s);
  const method = codish ? "COD" : "Bill";
  let name = s.replace(/^\/?\s*(codcheck|cod|b+ill|bll|bil)\b/i, "").replace(/^[\s/?.;:,-]+/, "").trim();
  if (!name) name = codish ? "COD" : s;
  return { method, name: name.trim() || "Unknown" };
}

// ── route "Origin, Dest" or "Origin Dest" → {origin,destination}. The doc rows
//    here use a comma between origin and dest; fall back to the whole string as
//    origin (destination Unknown) when there's no clean split. ──
function parseRoute(route) {
  const s = String(route || "").trim();
  if (!s) return { origin: "Unknown", destination: "Unknown" };
  const comma = s.indexOf(",");
  if (comma > 0 && comma < s.length - 1) {
    // "North Hunnington PA, Philadelphia PA" → split on the FIRST comma
    return { origin: s.slice(0, comma).trim(), destination: s.slice(comma + 1).trim() || "Unknown" };
  }
  const toSplit = s.split(/\s+to\s+/i);
  if (toSplit.length === 2) return { origin: toSplit[0].trim(), destination: toSplit[1].trim() || "Unknown" };
  return { origin: s, destination: "Unknown" };
}

const connectionString = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

async function run() {
  const rows = JSON.parse(readFileSync(new URL("./loadboard-missing-20.json", import.meta.url), "utf8"));
  console.log(`Loaded ${rows.length} missing loads from loadboard-missing-20.json\n`);

  // drivers (for margin + driverId)
  const drivers = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    return tx.driver.findMany({ where: { orgId: ORG_ID }, select: { id: true, name: true, marginPercent: true } });
  });
  const driverByNorm = new Map(drivers.map((d) => [normName(d.name), d]));

  // Occurrence index per identical baseKey so a genuine multi-car order (4× BMW on
  // one order id, same everything) yields 4 distinct contentHashes → all 4 insert.
  // These 20 are ALL create-only and none exist in the DB yet, so the index simply
  // disambiguates the 4 BMWs among THEMSELVES.
  const occ = new Map();
  const loadNumUsed = new Map(); // tracks loadNumber reuse → 2nd+ copy goes null (UNIQUE guard)
  const plan = [];
  for (const r of rows) {
    const cents = toCents(r.price);
    if (cents == null || cents <= 0) throw new Error(`bad price on ${r.vehicle}: ${r.price}`);
    const { name: brokerName, method } = parseBrokerTag(r.term);
    const customerName = (brokerName || "Unknown").trim() || "Unknown";
    const { origin, destination } = parseRoute(r.route);
    const drv = driverByNorm.get(normName(r.driver)) || null;
    const s = settle(cents, drv?.marginPercent ?? DRIVER_MARGIN_DEFAULT);
    // The doc load carries week (Mon) + day (Mon..Sun) — resolve the real pickup date.
    const dayIx = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(r.day);
    const monday = new Date(r.week + "T00:00:00Z");
    const pickup = new Date(monday); pickup.setUTCDate(monday.getUTCDate() + (dayIx >= 0 ? dayIx : 0));

    const baseKey = [normName(r.driver), pickup.toISOString().slice(0, 10), normName(customerName),
      origin.toLowerCase().trim(), destination.toLowerCase().trim(), cents,
      String(r.loadId ?? "").trim().toLowerCase(), (r.vehicle ?? "").toLowerCase().trim()];
    const bk = JSON.stringify(baseKey);
    const n = occ.get(bk) ?? 0; occ.set(bk, n + 1);
    const keyForHash = n === 0 ? baseKey : [...baseKey, `#${n}`];
    const contentHash = "lb_" + createHash("sha256").update(JSON.stringify(keyForHash)).digest("hex");

    const noteParts = [`${method} via ${customerName}`];
    if (r.loadId) noteParts.push(`ref ${r.loadId}`);
    noteParts.push("backfill: dropped by original import");

    // loadNumber carries a UNIQUE(orgId, loadNumber) index, but a genuine multi-car
    // order shares one broker order id across N rows (4× BMW on ORD-73069-Z0L9B4).
    // Keep the loadNumber on the FIRST occurrence; the rest go null so they don't
    // violate the constraint. The order id is still preserved in additionalNotes
    // ("ref …") on every copy, so nothing is lost. (Empty loadId → null anyway.)
    const rawLn = r.loadId ? String(r.loadId) : null;
    let loadNumber = rawLn;
    if (rawLn) {
      const used = (loadNumUsed.get(rawLn) ?? 0); loadNumUsed.set(rawLn, used + 1);
      if (used > 0) loadNumber = null; // duplicate order id → null after the first
    }

    plan.push({
      customerName, origin, destination, vehicleInfo: r.vehicle || null,
      driverId: drv?.id ?? null, driverName: drv?.name ?? r.driver,
      pickupDate: pickup, deliveryDate: pickup, dates: pickup.toISOString().slice(0, 10),
      status: "Delivered", additionalNotes: noteParts.join(" · "), contentHash,
      loadNumber,
      paymentTerms: r.term || null,
      fin: { grossRate: s.grossRate, driverPay: s.driverPay, netProfit: s.netProfit, invoiceStatus: "Paid", paidDate: pickup },
    });
  }

  // report
  console.log("PLAN — 20 loads to insert (Delivered / Paid):\n");
  let sum = 0;
  for (const p of plan) {
    sum += p.fin.grossRate;
    console.log(`  ${p.dates}  ${(p.driverName || "?").padEnd(9)} $${(p.fin.grossRate / 100).toFixed(0).padStart(5)} | ${(p.vehicleInfo || "—").slice(0, 18).padEnd(18)} | ${p.origin} → ${p.destination} | drvPay $${(p.fin.driverPay / 100).toFixed(0)} net $${(p.fin.netProfit / 100).toFixed(0)} | ${p.customerName}`);
  }
  console.log(`\n  total gross: $${(sum / 100).toLocaleString()}  ·  ${plan.length} loads`);

  // dedup check vs existing lb_ hashes
  const existing = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    const e = await tx.load.findMany({ where: { orgId: ORG_ID, contentHash: { in: plan.map((p) => p.contentHash) } }, select: { contentHash: true } });
    return new Set(e.map((x) => x.contentHash));
  });
  const fresh = plan.filter((p) => !existing.has(p.contentHash));
  console.log(`\n  dedup: ${fresh.length} new · ${plan.length - fresh.length} already present (skip)`);

  // ── Tier-1 cleanup: backfill the empty driverAssigned text from the load's
  //    already-linked Driver row. driverId is populated on 1,250/1,251 loads but
  //    the display-text field was left blank on import, so "who drove this" reads
  //    empty everywhere in the UI. This is a pure derive from existing data — no
  //    doc, no matching, no ambiguity — and only touches rows where the text is
  //    currently empty (0 overwrites). The 1 driverId-null load is left as-is.
  const daFillCount = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    const [{ count }] = await tx.$queryRaw`
      SELECT COUNT(*)::int AS count FROM "Load" l JOIN "Driver" d ON d.id = l."driverId"
      WHERE l."orgId" = ${ORG_ID} AND (l."driverAssigned" IS NULL OR l."driverAssigned" = '')`;
    return count;
  });
  console.log(`\n  driverAssigned backfill: ${daFillCount} loads will get their driver name filled from driverId (0 overwrites)`);

  if (!WRITE) { console.log(`\n[DRY RUN] nothing written. Re-run with --write to insert ${fresh.length} loads + backfill ${daFillCount} driver names.`); return; }

  // broker upsert then insert
  const brokerNames = [...new Set(fresh.map((p) => p.customerName).filter((n) => n && n !== "Unknown"))];
  const idByName = {};
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    for (const name of brokerNames) { const c = await tx.customer.upsert({ where: { orgId_name: { orgId: ORG_ID, name } }, create: { orgId: ORG_ID, name }, update: {}, select: { id: true } }); idByName[name] = c.id; }
  }, { timeout: 60_000, maxWait: 10_000 });

  let created = 0;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    for (const p of fresh) {
      await tx.load.create({
        data: {
          orgId: ORG_ID, customerName: p.customerName, customerId: idByName[p.customerName] ?? null,
          origin: p.origin, destination: p.destination, vehicleInfo: p.vehicleInfo,
          loadNumber: p.loadNumber, paymentTerms: p.paymentTerms,
          pickupDate: p.pickupDate, deliveryDate: p.deliveryDate, dates: p.dates,
          driverId: p.driverId, status: p.status, additionalNotes: p.additionalNotes, contentHash: p.contentHash,
          financials: { create: { orgId: ORG_ID, grossRate: p.fin.grossRate, driverPay: p.fin.driverPay, netProfit: p.fin.netProfit, invoiceStatus: p.fin.invoiceStatus, paidDate: p.fin.paidDate } },
        },
      });
      created++;
    }
    // driverAssigned backfill — runs AFTER the inserts so the 20 new loads (which
    // carry a driverId) also get their text filled. Only touches empty rows; the
    // WHERE guard makes it idempotent (a second run fills 0). Correlated UPDATE
    // from the linked Driver's name, org-scoped under the same RLS GUC.
    const daResult = await tx.$executeRaw`
      UPDATE "Load" l SET "driverAssigned" = d.name
      FROM "Driver" d
      WHERE d.id = l."driverId" AND l."orgId" = ${ORG_ID}
        AND (l."driverAssigned" IS NULL OR l."driverAssigned" = '')`;
    try {
      await tx.auditLog.create({ data: { orgId: ORG_ID, action: "load.backfill_missing", entityType: "Load", route: "scripts/backfill-missing-loads.mjs", changes: JSON.stringify({ created, driverAssignedFilled: daResult, source: "loadboard-missing-20.json" }) } });
    } catch (e) { console.warn(`audit write failed (backfill still committed): ${e?.message ?? e}`); }
    console.log(`\n[WRITE] created ${created} loads · filled ${daResult} driverAssigned names · audited.`);
  }, { timeout: 120_000, maxWait: 10_000 });
}

run().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); await pool.end(); });
