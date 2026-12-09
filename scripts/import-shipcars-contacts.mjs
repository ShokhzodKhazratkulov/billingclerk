/**
 * One-time importer: seed the Customer (broker) directory from Ship.Cars order
 * exports (.xlsx). Ship.Cars has no contact-book export, but every order row carries
 * the Shipper (= the broker) company + contact / phone / address / email + payment
 * term. We dedup those across the file(s) into one Customer per broker.
 *
 * SAFETY MODEL
 *  - DRY-RUN BY DEFAULT. Prints exactly what WOULD change (creates + field
 *    enrichments + a sample) and writes NOTHING. Pass --write to commit.
 *  - Upsert key = the app's own dedup guard @@unique([orgId, name]) (same as
 *    resolveCustomerId), so re-running is idempotent and never duplicates a broker.
 *  - ENRICH-ONLY on existing rows: a field is filled ONLY when the current value is
 *    null/empty. We never clobber a value a human already curated in the app.
 *  - RLS: writes run inside a $transaction that sets the app.current_org GUC (same
 *    mechanism as lib/with-org), so the rls_app prod role admits them.
 *
 * USAGE (from the project dir, so node_modules resolves):
 *   node --env-file=.env scripts/import-shipcars-contacts.mjs <file1.xlsx> [file2.xlsx]            # dry run
 *   node --env-file=.env scripts/import-shipcars-contacts.mjs --write <file1.xlsx> [file2.xlsx]    # commit
 *   ORG_ID=org_default  (default; override via env)
 */
import { execSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

// ── args ──
const argv = process.argv.slice(2);
const WRITE = argv.includes("--write");
const files = argv.filter((a) => !a.startsWith("--"));
const ORG_ID = process.env.ORG_ID || "org_default";
if (files.length === 0) {
  console.error("usage: node --env-file=.env scripts/import-shipcars-contacts.mjs [--write] <file.xlsx> [file2.xlsx]");
  process.exit(1);
}

// ── xlsx parse (no deps): cells keyed by their own ref so embedded newlines in a
//    <t xml:space="preserve"> never shift a column. ──
function unzipEntry(path, name) {
  try { return execSync(`unzip -p ${JSON.stringify(path)} ${JSON.stringify(name)}`, { maxBuffer: 1 << 30 }).toString("utf8"); }
  catch { return ""; }
}
function dec(s) {
  return s
    // Numeric entities first (decimal + hex) — covers &#8209; (non-breaking hyphen),
    // smart quotes, etc. that leak from OCR'd / pasted broker names. \n\r → space.
    .replace(/&#(\d+);/g, (_, n) => { const c = +n; return c === 10 || c === 13 ? " " : String.fromCodePoint(c); })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}
function parseXlsx(file) {
  const sheet = unzipEntry(file, "xl/worksheets/sheet1.xml");
  if (!sheet) throw new Error(`cannot read sheet1 from ${file}`);
  const colNum = (ref) => { const c = ref.match(/^[A-Z]+/)[0]; let n = 0; for (const ch of c) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
  const rowNum = (ref) => +ref.match(/\d+$/)[0];
  const grid = {}; let maxC = 0, maxR = 0;
  for (const cm of sheet.matchAll(/<c r="([A-Z]+\d+)"(?:\s+[^>]*?\st="([^"]+)")?[^>]*>([\s\S]*?)<\/c>/g)) {
    const [, ref, , body] = cm; const r = rowNum(ref), c = colNum(ref);
    let v = ""; const tM = body.match(/<t[^>]*>([\s\S]*?)<\/t>/); const vM = body.match(/<v>([\s\S]*?)<\/v>/);
    if (tM) v = dec(tM[1]); else if (vM) v = dec(vM[1]);
    (grid[r] ??= {})[c] = v.trim(); maxC = Math.max(maxC, c); maxR = Math.max(maxR, r);
  }
  const rows = [];
  for (let r = 1; r <= maxR; r++) { const a = []; for (let c = 0; c <= maxC; c++) a.push(grid[r]?.[c] ?? ""); rows.push(a); }
  const H = rows[0] || [];
  const idx = (name) => H.findIndex((h) => h.trim() === name);
  const I = {
    co: idx("Shipper Company"), contact: idx("Shipper Contact"), addr: idx("Shipper Address"),
    phone: idx("Shipper Phone"), email: idx("Shipper Email"), mc: idx("Shipper MC"),
    term: idx("Payment Term"), rate: idx("Rate($)"),
  };
  return rows.slice(1).filter((r) => r.some((x) => x !== "")).map((r) => ({
    company: r[I.co] || "", contact: r[I.contact] || "", address: r[I.addr] || "",
    phone: r[I.phone] || "", email: r[I.email] || "", mc: I.mc >= 0 ? (r[I.mc] || "") : "",
    term: r[I.term] || "", rate: parseFloat((r[I.rate] || "").replace(/[$,]/g, "")) || 0,
  }));
}

// ── dedup brokers across all files. Normalize the name so "ACV Transportation LLC"
//    and "ACV Transportation" collapse, but keep the FIRST-seen display spelling. ──
function normName(s) {
  return s.toLowerCase().replace(/[.,]/g, "").replace(/\s+/g, " ")
    .replace(/\b(llc|inc|corp|co|ltd|transport(ation)?|logistics|auto|motors)\b/g, "").trim();
}
function cleanField(s) { return (s || "").replace(/\s+/g, " ").trim() || null; }
function cleanEmail(s) { const e = (s || "").trim().toLowerCase(); return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) ? e : null; }

// US ZIP off the tail of an address ("…, Tampa, FL 33606" → "33606"); else null.
function zipOf(addr) { const m = (addr || "").match(/\b(\d{5})(?:-\d{4})?\s*$/); return m ? m[1] : null; }

const rawRows = files.flatMap(parseXlsx);
const map = new Map();
for (const r of rawRows) {
  if (!r.company.trim()) continue;
  const key = normName(r.company) || r.company.toLowerCase();
  const e = map.get(key) || { name: r.company.trim(), contactName: null, email: null, phone: null, address: null, zip: null, mcNumber: null, paymentTerms: null, emailSet: new Set(), phoneSet: new Set(), loads: 0, revenue: 0 };
  // prefer the first non-empty value for each single-value contact field
  e.contactName ??= cleanField(r.contact);
  e.email ??= cleanEmail(r.email);
  e.phone ??= cleanField(r.phone);
  e.address ??= cleanField(r.address);
  e.zip ??= zipOf(r.address);
  e.mcNumber ??= cleanField(r.mc);
  e.paymentTerms ??= cleanField(r.term);
  // collect ALL distinct emails/phones across this broker's rows (for the extras)
  const em = cleanEmail(r.email); if (em) e.emailSet.add(em);
  const ph = cleanField(r.phone); if (ph) e.phoneSet.add(ph);
  e.loads += 1; e.revenue += r.rate;
  map.set(key, e);
}
// Finalize: emails/phones = the EXTRAS (everything in the set minus the primary).
const brokers = [...map.values()].map((e) => ({
  ...e,
  emails: [...e.emailSet].filter((x) => x !== e.email),
  phones: [...e.phoneSet].filter((x) => x !== e.phone),
})).sort((a, b) => b.loads - a.loads);

console.log(`Parsed ${rawRows.length} order rows from ${files.length} file(s) → ${brokers.length} distinct brokers.`);
console.log(`  with email: ${brokers.filter((b) => b.email).length} · phone: ${brokers.filter((b) => b.phone).length} · address: ${brokers.filter((b) => b.address).length} · terms: ${brokers.filter((b) => b.paymentTerms).length}`);

// ── DB ──
const connectionString = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

// Scalar Customer columns we ENRICH (fill only when currently null). paymentTerms
// is handled separately (create-default the dispatcher may have tuned).
const ENRICH_FIELDS = ["contactName", "email", "phone", "mcNumber", "address", "zip", "usDot"];

async function run() {
  const existing = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    return tx.customer.findMany({ where: { orgId: ORG_ID }, select: {
      id: true, name: true, contactName: true, email: true, phone: true, mcNumber: true,
      paymentTerms: true, address: true, zip: true, usDot: true, emails: true, phones: true,
    } });
  });
  const byName = new Map(existing.map((c) => [c.name.toLowerCase().trim(), c]));

  let toCreate = 0, toEnrich = 0;
  const enrichSamples = [], createSamples = [];
  const plan = [];
  for (const b of brokers) {
    const hit = byName.get(b.name.toLowerCase().trim());
    if (!hit) {
      toCreate += 1;
      if (createSamples.length < 8) createSamples.push(`+ ${b.name}  (${b.loads} loads, email:${b.email || "—"})`);
      plan.push({ kind: "create", b });
    } else {
      // enrich-only: which currently-null scalar fields can we fill?
      const fill = {};
      for (const f of ENRICH_FIELDS) if (!hit[f] && b[f]) fill[f] = b[f];
      if (!hit.paymentTerms && b.paymentTerms) fill.paymentTerms = b.paymentTerms;
      // Extra emails/phones: union the import's extras into the existing array (don't
      // duplicate, don't drop what a human added). Only write if it actually grows.
      const mergedEmails = [...new Set([...(hit.emails ?? []), ...b.emails])];
      const mergedPhones = [...new Set([...(hit.phones ?? []), ...b.phones])];
      if (mergedEmails.length > (hit.emails?.length ?? 0)) fill.emails = mergedEmails;
      if (mergedPhones.length > (hit.phones?.length ?? 0)) fill.phones = mergedPhones;
      if (Object.keys(fill).length) {
        toEnrich += 1;
        if (enrichSamples.length < 8) enrichSamples.push(`~ ${b.name}  fill: ${Object.keys(fill).join(", ")}`);
        plan.push({ kind: "enrich", id: hit.id, fill, name: b.name });
      }
    }
  }

  console.log(`\nAgainst org ${ORG_ID}: ${existing.length} existing customers.`);
  console.log(`PLAN: create ${toCreate} new · enrich ${toEnrich} existing · ${brokers.length - toCreate - toEnrich} unchanged.`);
  if (createSamples.length) console.log("\nsample creates:\n  " + createSamples.join("\n  "));
  if (enrichSamples.length) console.log("\nsample enrichments:\n  " + enrichSamples.join("\n  "));

  if (!WRITE) {
    console.log(`\n[DRY RUN] nothing written. Re-run with --write to commit ${toCreate} creates + ${toEnrich} enrichments.`);
    return;
  }

  // ── COMMIT: one tx, GUC set, batched upserts + an audit row. ──
  console.log(`\n[WRITE] committing…`);
  let created = 0, enriched = 0;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    for (const p of plan) {
      if (p.kind === "create") {
        await tx.customer.create({ data: {
          orgId: ORG_ID, name: p.b.name, contactName: p.b.contactName, email: p.b.email,
          phone: p.b.phone, mcNumber: p.b.mcNumber, paymentTerms: p.b.paymentTerms, status: "Active",
          address: p.b.address, zip: p.b.zip, usDot: p.b.usDot, emails: p.b.emails, phones: p.b.phones,
        } });
        created += 1;
      } else {
        await tx.customer.update({ where: { id: p.id }, data: p.fill });
        enriched += 1;
      }
    }
    // Audit the bulk import (best-effort; AuditLog is RLS-governed too).
    try {
      await tx.auditLog.create({ data: {
        orgId: ORG_ID, action: "customer.import", entityType: "Customer",
        route: "scripts/import-shipcars-contacts.mjs",
        changes: JSON.stringify({ source: "ship.cars xlsx", files, created, enriched, brokers: brokers.length }),
      } });
    } catch (e) { console.warn("  (audit row skipped:", e.message, ")"); }
  }, { timeout: 120_000, maxWait: 10_000 });

  console.log(`\nDONE: created ${created} · enriched ${enriched}. Customer directory now seeded from Ship.Cars.`);
}

run()
  .catch((e) => { console.error("IMPORT FAILED:", e); process.exitCode = 1; })
  .finally(async () => { await prisma.$disconnect(); await pool.end(); });
