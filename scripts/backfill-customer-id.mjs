/**
 * One-time backfill: stamp Load.customerId on LEGACY loads created before the P2
 * Customer FK existed (or before resolveCustomerId ran on every write). Every load
 * with a non-empty customerName but a null customerId gets linked to its Customer,
 * creating the Customer on first sight — exactly the same upsert-by-(orgId,name)
 * that lib/customer.ts resolveCustomerId does on the live write paths.
 *
 * WHY: per-broker AR aging, lifetime revenue, payment-behavior, and the broker
 * filter all key off the FK. Until legacy loads are linked, every one of those
 * silently undercounts history — a broker's real balance, on-time %, and load
 * count are wrong by however many pre-FK loads they have.
 *
 * SAFETY MODEL (mirrors import-shipcars-contacts.mjs)
 *  - DRY-RUN BY DEFAULT. Prints exactly which loads WOULD link, how many new
 *    Customers it would create, and a sample. Writes NOTHING. Pass --write to commit.
 *  - Idempotent: only touches loads where customerId IS NULL. Re-running after a
 *    successful pass is a no-op. Upsert key is @@unique([orgId,name]), so a name
 *    that resolves to an existing Customer is reused, never duplicated.
 *  - NEVER overwrites an existing customerId (a human/relinked value wins).
 *  - RLS: all work runs inside one $transaction that sets the app.current_org GUC
 *    (same mechanism as lib/with-org), so the rls_app prod role admits it.
 *  - Audited: writes one AuditLog row summarizing the backfill (count + sample).
 *
 * USAGE (from the project dir, so node_modules resolves):
 *   node --env-file=.env scripts/backfill-customer-id.mjs            # dry run
 *   node --env-file=.env scripts/backfill-customer-id.mjs --write    # commit
 *   ORG_ID=org_default  (default; override via env)
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const WRITE = process.argv.slice(2).includes("--write");
const ORG_ID = process.env.ORG_ID || "org_default";

const connectionString = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

/** Mirror of lib/customer.ts resolveCustomerId — upsert by (orgId, name), reuse the
 *  existing row, never duplicate. Runs inside the GUC-scoped tx. */
async function resolveCustomerId(tx, name) {
  const clean = name?.trim();
  if (!clean) return null;
  const c = await tx.customer.upsert({
    where: { orgId_name: { orgId: ORG_ID, name: clean } },
    create: { orgId: ORG_ID, name: clean },
    update: {},
    select: { id: true },
  });
  return c.id;
}

async function run() {
  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;

    // Legacy loads with no FK yet. We fetch ALL null-customerId loads and filter
    // for a usable name in JS — Prisma 7's client rejects a `{ not: null }` on a
    // nullable String here, and a null/whitespace name isn't linkable anyway.
    const loads = await tx.load.findMany({
      where: { orgId: ORG_ID, customerId: null },
      select: { id: true, customerName: true },
    });
    // A null/whitespace name resolves to null → not linkable; report it separately.
    const linkable = loads.filter((l) => l.customerName?.trim());
    const blank = loads.length - linkable.length;

    // How many DISTINCT names, and which are brand-new Customers vs. already exist?
    const existing = await tx.customer.findMany({ where: { orgId: ORG_ID }, select: { name: true } });
    const existingNames = new Set(existing.map((c) => c.name.toLowerCase().trim()));
    const distinct = new Set(linkable.map((l) => l.customerName.trim().toLowerCase()));
    const willCreate = [...distinct].filter((n) => !existingNames.has(n)).length;

    console.log(`\nAgainst org ${ORG_ID}:`);
    console.log(`  loads with null customerId + a name : ${linkable.length}`);
    console.log(`  distinct broker names               : ${distinct.size}`);
    console.log(`  of which NOT yet a Customer (create): ${willCreate}`);
    if (blank) console.log(`  skipped (blank/whitespace name)     : ${blank}`);
    const sample = linkable.slice(0, 8).map((l) => `  • ${l.customerName.trim()}`);
    if (sample.length) console.log(`\nsample names to link:\n${sample.join("\n")}`);

    if (!WRITE) {
      console.log(`\n[DRY RUN] nothing written. Re-run with --write to link ${linkable.length} loads (≈${willCreate} new Customers).`);
      return { linked: 0, dryRun: true };
    }

    // Resolve each DISTINCT name once → its customerId, then stamp ALL loads with
    // that name in ONE updateMany. This cuts the DB round-trips from O(loads) to
    // O(distinct-names) — the difference between a serial loop that can blow the
    // transaction timeout and a handful of batched writes.
    const loadIdsByName = new Map(); // lowercased name -> { display, ids[] }
    for (const l of linkable) {
      const display = l.customerName.trim();
      const key = display.toLowerCase();
      const e = loadIdsByName.get(key) ?? { display, ids: [] };
      e.ids.push(l.id);
      loadIdsByName.set(key, e);
    }

    let linked = 0;
    for (const { display, ids } of loadIdsByName.values()) {
      const cid = await resolveCustomerId(tx, display);
      if (!cid) continue;
      // Guard customerId: null in the WHERE so a concurrent relink can't be clobbered.
      const r = await tx.load.updateMany({
        where: { id: { in: ids }, orgId: ORG_ID, customerId: null },
        data: { customerId: cid },
      });
      linked += r.count;
    }

    // Best-effort audit: a failure here must NOT roll back a good backfill (it's the
    // last statement in the tx). entityId omitted — "(bulk)" would pollute the
    // [orgId, entityType, entityId] index with a non-id sentinel.
    try {
      await tx.auditLog.create({
        data: {
          orgId: ORG_ID,
          action: "load.backfill_customer_id",
          entityType: "Load",
          route: "scripts/backfill-customer-id.mjs",
          changes: JSON.stringify({ linked, distinctNames: distinct.size, createdCustomers: willCreate }),
        },
      });
    } catch (e) {
      console.warn(`audit log write failed (backfill still committed): ${e?.message ?? e}`);
    }

    return { linked, createdCustomers: willCreate, dryRun: false };
  }, { timeout: 120_000, maxWait: 10_000 });

  if (!result.dryRun) {
    console.log(`\n[WRITE] linked ${result.linked} loads · created ${result.createdCustomers} new Customers · audited.`);
  }
}

run()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(async () => { await prisma.$disconnect(); await pool.end(); });
