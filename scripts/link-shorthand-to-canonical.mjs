/**
 * Link loadboard SHORTHAND brokers to their canonical Ship.Cars customer.
 *
 * The loadboard used short broker names ("Ready", "Syngin", "RPM") while the
 * Ship.Cars-seeded Contact Book has the full name + contact/email/terms
 * ("Ready Logistics", "Syngin Technology", "RPM Freight Systems"). My earlier
 * cleanup consolidated the loadboard variants but never LINKED them to the
 * canonical row, so ~1000 loads sit on a bare shorthand customer with no AR info.
 *
 * This repoints each shorthand's loads (customerId + denormalized customerName)
 * to its canonical match (KEEPING the canonical name + email + terms) and deletes
 * the now-empty shorthand row. Match = canonical name whose first word / prefix
 * equals the shorthand (computed live, printed for the audit trail — NOT a blind
 * fuzzy merge). Also blanks residual payment-note "brokers" that slipped the first
 * pass (the method is already in additionalNotes).
 *
 * Dry-run by default; --write commits. RLS/GUC-scoped, audited.
 * USAGE: node --env-file=.env scripts/link-shorthand-to-canonical.mjs [--write]
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const WRITE = process.argv.slice(2).includes("--write");
const ORG_ID = process.env.ORG_ID || "org_default";
const cs = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString: cs, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
// residual payment-note detector (looser tail-cases the first pass missed).
const isPaymentNote = (s) => /\b(got the money|got money|send picture|deposited|zelled|cash|check)\b/i.test(s);

async function run() {
  const r = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    const all = await tx.customer.findMany({ where: { orgId: ORG_ID }, select: { id: true, name: true, email: true, contactName: true, _count: { select: { loads: true } } } });

    // shorthand = has loads, no Ship.Cars info, no digits in name (price-notes have digits).
    const shorthand = all.filter((c) => c._count.loads > 0 && !c.email && !c.contactName && !/[0-9]/.test(c.name) && c.name.trim());
    // canonical = Ship.Cars-derived (has email or a contact name).
    const canonical = all.filter((c) => c.email || c.contactName);

    function matchCanonical(sh) {
      const sn = norm(sh.name);
      if (!sn) return null;
      const cands = canonical.filter((c) => { const cn = norm(c.name); return cn === sn || cn.startsWith(sn + " ") || cn.split(" ")[0] === sn; });
      if (!cands.length) return null;
      // most-loaded canonical wins a multi (and is printed as [multi] for the trail).
      return { c: cands.sort((a, b) => b._count.loads - a._count.loads)[0], multi: cands.length > 1 };
    }

    const merges = [], residualNotes = [];
    for (const sh of shorthand.sort((a, b) => b._count.loads - a._count.loads)) {
      const m = matchCanonical(sh);
      if (m) merges.push({ sh, keep: m.c, multi: m.multi });
      else if (isPaymentNote(sh.name)) residualNotes.push(sh);
    }

    console.log(`\nSHORTHAND → CANONICAL merges: ${merges.length}`);
    for (const x of merges) console.log(`  [${x.multi ? "multi" : "high "}] "${x.sh.name}"(${x.sh._count.loads}) → "${x.keep.name}"  ${x.keep.email || ""}`);
    console.log(`\nresidual payment-note brokers to blank: ${residualNotes.length}`);
    for (const n of residualNotes) console.log(`  "${n.name}"(${n._count.loads})`);

    if (!WRITE) { console.log(`\n[DRY RUN] nothing written. Re-run with --write.`); return { dryRun: true }; }

    let repointed = 0, blanked = 0, deleted = 0;
    for (const x of merges) {
      const u = await tx.load.updateMany({ where: { orgId: ORG_ID, customerId: x.sh.id }, data: { customerId: x.keep.id, customerName: x.keep.name } });
      repointed += u.count;
      await tx.customer.deleteMany({ where: { id: x.sh.id, orgId: ORG_ID } });
      deleted += 1;
    }
    for (const n of residualNotes) {
      const u = await tx.load.updateMany({ where: { orgId: ORG_ID, customerId: n.id }, data: { customerId: null, customerName: "" } });
      blanked += u.count;
      await tx.customer.deleteMany({ where: { id: n.id, orgId: ORG_ID } });
      deleted += 1;
    }
    await tx.auditLog.create({ data: { orgId: ORG_ID, action: "load.link_shorthand_canonical", entityType: "Load", route: "scripts/link-shorthand-to-canonical.mjs", changes: JSON.stringify({ merges: merges.length, repointed, blanked, deleted }) } });
    return { dryRun: false, repointed, blanked, deleted, merges: merges.length };
  }, { timeout: 180_000, maxWait: 10_000 });

  if (!r.dryRun) console.log(`\n[WRITE] ${r.merges} merges · repointed ${r.repointed} loads to canonical · blanked ${r.blanked} · deleted ${r.deleted} customers · audited.`);
}

run().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); await pool.end(); });
