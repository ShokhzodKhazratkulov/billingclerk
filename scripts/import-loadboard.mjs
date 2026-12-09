/**
 * One-time importer: migrate a friend's hand-built car-haul LoadBoard xlsx (27
 * weekly tabs, Dec 2025 → Jul 2026) into BillingClerk as real Load + Financials
 * rows. The board is a per-DRIVER weekly grid: each sheet stacks driver-blocks;
 * each block lays a week's loads across 7 day-columns. A load row carries a
 * route ("Origin Dest"), a price ($), a "bill/<Broker>" or "COD/<Broker>" tag,
 * a vehicle, and an order id.
 *
 * SAFETY MODEL (mirrors import-shipcars-contacts.mjs)
 *  - DRY-RUN BY DEFAULT. Parses, classifies, resolves brokers/drivers IN MEMORY,
 *    prints the PLAN + a per-sheet anomaly table + sample decoded rows, writes
 *    NOTHING. Pass --write to commit.
 *  - IDEMPOTENT. Dedup on a deterministic synthetic Load.contentHash (the column's
 *    @@unique([orgId,contentHash]) is the same "one input ≠ two loads" guard the
 *    bot/web use). Key = driver+date+broker+origin+dest+grossCents. Re-running the
 *    whole workbook is a no-op.
 *  - MONEY = INTEGER CENTS. grossRate via dollars*100 (half-up); driverPay/netProfit
 *    via the same settle() formula as money.ts (margin from the matched driver, or
 *    company-keeps-all when no driver matches). A bad price rejects that one row,
 *    never aborts the run.
 *  - RLS. All DB work inside a $transaction that sets the app.current_org GUC.
 *  - AUDITED. One load.import AuditLog row (best-effort).
 *  - CREATE-ONLY. Never updates an existing load.
 *
 * POLICY (owner-chosen): historical loads import as status="Delivered" +
 * invoiceStatus="Paid" (paidDate = pickupDate) — past weeks are settled, so the
 * dispatch board shows only live work and AR aging isn't flooded with phantom
 * overdue. Override with --status / --unpaid if needed.
 *
 * USAGE (from the project dir, so node_modules resolves):
 *   node --env-file=.env scripts/import-loadboard.mjs "~/Downloads/LoadBoard 2026 (1).xlsx"            # dry run
 *   node --env-file=.env scripts/import-loadboard.mjs --write "~/Downloads/LoadBoard 2026 (1).xlsx"    # commit
 *   flags: --write  --only-sheet=N (pilot one sheet)  --skip-sheets=1,28  --unpaid  --status=Delivered
 *   ORG_ID=org_default (default)
 */
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

// ── args ──
const argv = process.argv.slice(2);
const WRITE = argv.includes("--write");
const UNPAID = argv.includes("--unpaid");
const ORG_ID = process.env.ORG_ID || "org_default";
const STATUS = (argv.find((a) => a.startsWith("--status=")) || "--status=Delivered").split("=")[1];
const DRIVER_MARGIN = +((argv.find((a) => a.startsWith("--driver-margin=")) || "--driver-margin=30").split("=")[1]);
if (!Number.isFinite(DRIVER_MARGIN) || DRIVER_MARGIN < 0 || DRIVER_MARGIN > 100) { console.error(`--driver-margin must be 0-100, got ${DRIVER_MARGIN}`); process.exit(1); }
const NO_CREATE_DRIVERS = argv.includes("--no-create-drivers");
const ONLY = (() => { const a = argv.find((x) => x.startsWith("--only-sheet=")); return a ? +a.split("=")[1] : null; })();
// Skip only sheet28 (the "Sheet2" scratch tab) by default. Sheet1 ("1229-14") is
// REAL Dec-2025/early-Jan ops data (26 loads, incl. driver Shaxboz) — it was wrongly
// skipped before, dropping those loads.
const SKIP = new Set(((argv.find((a) => a.startsWith("--skip-sheets=")) || "--skip-sheets=28").split("=")[1] || "")
  .split(",").map((s) => +s.trim()).filter(Boolean));
const FILE = argv.find((a) => !a.startsWith("--"))?.replace(/^~/, process.env.HOME);
if (!FILE) { console.error('usage: node --env-file=.env scripts/import-loadboard.mjs [--write] "<file.xlsx>"'); process.exit(1); }

// ── xlsx read (deps-free; mirrors scripts/loadboard-parse.mjs) ──
function entry(name) { try { return execSync(`unzip -p ${JSON.stringify(FILE)} ${JSON.stringify(name)}`, { maxBuffer: 1 << 30 }).toString("utf8"); } catch { return ""; } }
const ss = [];
for (const m of entry("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)) {
  const parts = [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]);
  ss.push(parts.join("")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16))));
}
function parseSheet(file) {
  const xml = entry(file); if (!xml) return [];
  const colNum = (ref) => { const c = ref.match(/^[A-Z]+/)[0]; let n = 0; for (const ch of c) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
  const rowNum = (ref) => +ref.match(/\d+$/)[0];
  const grid = {}; let maxC = 0, maxR = 0;
  // Match BOTH self-closing cells (<c r=.. s=.. t=../>) and open/close cells
  // (<c ..>body</c>). The old pattern only matched the open/close form, so a
  // self-closing empty cell broke the stream and a preceding cell's lazy body
  // capture swallowed following cells — silently losing values (e.g. a driver-name
  // string cell sitting next to an empty styled cell). The alternation `/>|>body</c>`
  // closes that hole.
  for (const cm of xml.matchAll(/<c r="([A-Z]+\d+)"(?:\s+[^>]*?\st="([^"]+)")?[^>]*?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const [, ref, t, body = ""] = cm; const r = rowNum(ref), c = colNum(ref);
    let v = ""; const vM = body.match(/<v>([\s\S]*?)<\/v>/); const isM = body.match(/<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>/);
    if (t === "s" && vM) v = ss[+vM[1]] ?? ""; else if (isM) v = isM[1]; else if (vM) v = vM[1];
    (grid[r] ??= {})[c] = String(v); maxC = Math.max(maxC, c); maxR = Math.max(maxR, r);
  }
  const rows = []; for (let r = 1; r <= maxR; r++) { const a = []; for (let c = 0; c <= maxC; c++) a.push(grid[r]?.[c] ?? ""); rows.push(a); }
  return rows;
}
// list sheet files in workbook order
function sheetFiles() {
  const wb = entry("xl/workbook.xml"); const rels = entry("xl/_rels/workbook.xml.rels");
  const relMap = {}; for (const m of rels.matchAll(/Id="([^"]+)"[^>]*Target="([^"]+)"/g)) relMap[m[1]] = m[2].replace(/^\/?xl\//, "");
  const out = [];
  for (const m of wb.matchAll(/<sheet [^>]*name="([^"]*)"[^>]*r:id="([^"]*)"/g)) out.push({ name: m[1], file: "xl/" + relMap[m[2]] });
  return out;
}
const serialToDate = (n) => { const v = +n; if (!isFinite(v) || v < 20000 || v > 60000) return null; return new Date(Date.UTC(1899, 11, 30) + v * 86400000).toISOString().slice(0, 10); };
// The loadboard's real window is Dec-2025 .. Jul-2026. Sheet1 typed its December
// dates a YEAR forward (serial 46385 = 2026-12-29, the haul was 2025-12-29). Any
// parsed pickup after 2026-08-01 is that year typo → shift back exactly one year.
// (Confirmed by the user: "it is 2025".) ISO string in → corrected ISO out.
function correctYearTypo(iso) {
  if (!iso || iso <= "2026-08-01") return iso;
  return String(+iso.slice(0, 4) - 1) + iso.slice(4);
}

// Two sheets typed a DUPLICATE week's date serials (real loads, wrong week — the
// cell dates duplicate a neighbor, but the TAB NAME gives the intended week). The
// loads are genuine + distinct (0 overlap with the duplicated sheet), so we shift
// them to the intended week, preserving weekday. Keyed by tab name; days to add:
//   "126-21"      (Jan 26–Feb 1): cells say Jan 12–18 → +14 days
//   "06.29-07.05" (Jun 29–Jul 5): cells say Jun 22–28 → +7 days
const SHEET_DATE_SHIFT = { "126-21": 14, "06.29-07.05": 7 };
function shiftDate(iso, days) {
  if (!iso || !days) return iso;
  const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// ── value helpers ──
const isNum = (s) => s !== "" && s != null && isFinite(+String(s).replace(/[,$]/g, ""));
const num = (s) => +String(s).replace(/[,$]/g, "");
function toCents(dollars) { const n = num(dollars); if (!isFinite(n) || n < 0) return null; return Math.round(n * 100); } // half-up
// Mirrors src/lib/money.ts settle() EXACTLY, guards included — a corrupt gross or an
// out-of-range margin THROWS (caller pushes the row to rejected[]) rather than booking
// a negative driverPay. money.ts is the single source of truth; this keeps the formula
// AND the invariants identical.
function settle(grossCents, marginPercent) {
  if (!Number.isFinite(grossCents) || grossCents < 0) throw new Error(`settle: grossCents must be non-negative finite, got ${grossCents}`);
  if (marginPercent != null && (!Number.isFinite(marginPercent) || marginPercent < 0 || marginPercent > 100)) throw new Error(`settle: marginPercent must be 0-100, got ${marginPercent}`);
  if (marginPercent && marginPercent > 0) { const net = Math.round(grossCents * (marginPercent / 100)); return { grossRate: grossCents, driverPay: grossCents - net, netProfit: net }; }
  return { grossRate: grossCents, driverPay: 0, netProfit: grossCents }; // no driver/margin → company keeps all
}
const normName = (s) => String(s || "").toLowerCase().replace(/\b(llc|inc|incorporated|corp|co|company|transport|logistics|trucking|carrier)\b/g, "").replace(/[^a-z0-9]/g, "").trim();
// Parse a broker tag in ANY of the friend's forms → { method, name }. Canonical is
// "bill/Broker" / "COD/Broker", but the source has typos and shorthands:
//   bill?Syngin, bill.Ready, bill;/Ready, bll/Carsarrive, BBill/Montway,
//   /Bill/Ready, /billCarsarrive, bare "COD", bare "Ready"/"Carsarrive",
//   "EZ Load/ Deposited", "CODCheck/ACH deposited", "Deposited".
function parseBrokerTag(tag) {
  let s = String(tag || "").trim();
  if (!s) return { method: null, name: null };
  // Determine method: starts with a bill-ish or cod-ish token (tolerate typos:
  // bll, bbill, leading slash, doubled letters).
  const codish = /^\/?\s*(cod|codcheck)\b/i.test(s);
  const billish = /^\/?\s*(b+ill|bll|bil)\b/i.test(s);
  const method = codish ? "COD" : "Bill"; // default to Bill (the dominant case)
  // Strip the leading method token + ANY separator (/ ? . ; : space), leaving the
  // broker name. If nothing remains (bare "COD"/"bill"), the name is the method's
  // payee bucket — use the whole tag as the name so it still groups.
  let name = s
    .replace(/^\/?\s*(codcheck|cod|b+ill|bll|bil)\b/i, "")   // drop the method word
    .replace(/^[\s/?.;:,-]+/, "")                            // drop any separator(s)
    .trim();
  if (!name) name = codish ? "COD" : (billish ? s : s);      // bare tag → keep it as the name
  return { method, name: name.trim() };
}
// "Doyletown PA Shinston WV" → origin/dest. Split on the FIRST 2-letter state token's
// end: everything through the first ", ST" or " ST" is origin, the rest is dest.
const STATES = "AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC".split(" ");
const isState = (tok) => STATES.includes(tok.toUpperCase());
function parseRoute(route) {
  const s = String(route || "").trim().replace(/,/g, " ").replace(/\s+/g, " ");
  if (!s) return { origin: "Unknown", destination: "Unknown", needsReview: true };
  // Explicit " to " separator ("Philly to Shinston WV").
  const toSplit = s.split(/\s+to\s+/i);
  if (toSplit.length === 2) return { origin: toSplit[0].trim() || "Unknown", destination: toSplit[1].trim() || "Unknown", needsReview: false };
  // Split right after the FIRST state token. "Colonial Heights VA Prospect Park PA"
  // → tokens; first state is "VA" at index 2 → origin = words[0..2], dest = rest.
  const w = s.split(" ");
  const firstStateIx = w.findIndex(isState);
  if (firstStateIx >= 0 && firstStateIx < w.length - 1) {
    const origin = w.slice(0, firstStateIx + 1).join(" ");
    const destination = w.slice(firstStateIx + 1).join(" ");
    const destHasState = w.slice(firstStateIx + 1).some(isState);
    return { origin, destination, needsReview: !destHasState };
  }
  return { origin: s, destination: "Unknown", needsReview: true };
}
// fuzzy driver match (tiny roster). exact → startsWith → Levenshtein ≤2 on normalized.
function lev(a, b) { const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 0; j <= b.length; j++) d[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; }
function matchDriver(raw, drivers) {
  const n = normName(raw); if (!n) return null;
  let best = null, bestD = 99;
  for (const d of drivers) { const dn = normName(d.name); if (dn === n) return d; if (dn.startsWith(n) || n.startsWith(dn)) { if (1 < bestD) { best = d; bestD = 1; } } const l = lev(n, dn); if (l < bestD) { best = d; bestD = l; } }
  return bestD <= 2 ? best : null;
}

// ── block + window parsing ──
const DAY_STARTS = [1, 6, 11, 16, 21, 26, 31];
// A block-BOUNDARY row is the per-driver totals strip: col37 == "Total Loads"
// (with col36 "Dispatch"/"Driver"). NOT the "Total Bill" header (that label sits
// in the day-header row at col35 and is NOT a boundary). Keying on "Total Loads"
// is what separates the real block end from the column-header row.
const isTotalsRow = (row) => /^total loads$/i.test((row[37] || "").trim());
// Words that look name-ish in col0/col1 but are NOT drivers: day labels, section
// headers, and vehicle makes (col0 also carries vehicle names on some rows).
const NOT_NAME = new Set(["monday","tuesday","wednesday","thursday","friday","saturday","sunday","date","price","gross","range","total","dispatch","driver","bill","cod","rpm","ford","chevy","chevrolet","toyota","honda","nissan","jeep","ram","subaru","kia","hyundai","mazda","buick","dodge","chrysler","cadillac","lincoln","gmc","mercedes","mersedes","audi","bmw","volvo","lexus","acura","tesla","volkswagen","mini","jaguar","porsche","rivian","mitsubishi","mitubishi","land","rover","range"]);
/** A driver block-head name: a SINGLE alphabetic word (3-15 chars), not a US state,
 *  not a day/header/section/vehicle word. Catches Habibullo/Shako/Ravshan/Maruf/
 *  Shaxboz; rejects Monday/Gross/Chevy/Ford/route fragments/numbers. */
function isDriverName(s) {
  s = String(s || "").trim();
  if (!/^[A-Za-z]{3,15}$/.test(s)) return false; // one alphabetic word only
  if (isState(s)) return false;
  if (NOT_NAME.has(s.toLowerCase())) return false;
  return true;
}
const isHeaderLabel = (s) => /^(price|date|total bill|total cod|total bill count|dispatch|driver|total loads)$/i.test(String(s || "").trim());

/** Classify a 5-cell day window [route, price, broker, orderId, vehicle] into a
 *  load. The fixed offsets are confirmed from the raw grid (R3/R30): +0 route,
 *  +1 price, +2 bill/COD tag, +3 orderId, +4 vehicle. A real load REQUIRES a
 *  bill/COD broker tag at +2 AND a numeric price at +1 — that's what separates a
 *  load from a subtotal/spacer/continuation cell (the over-count came from
 *  treating any stray number as a load). */
function classifyWindow(win) {
  const route = (win[0] || "").trim();
  const priceCell = win[1];
  const brokerTag = (win[2] || "").trim();
  const orderId = (win[3] || "").trim() || null;
  // +4 is vehicle, but the next day's price/COD total sometimes bleeds into this
  // slot as a bare number — drop a pure-numeric vehicle (it's not a vehicle).
  let vehicle = (win[4] || "").trim() || null;
  if (vehicle && isNum(vehicle)) vehicle = null;
  // LOAD GATE: a real load = a route that contains a US state + a valid price. That
  // is what separates a load from a header/spacer/subtotal cell. The broker TAG at
  // +2 only names who pays — it does NOT decide whether this is a load. The earlier
  // strict `bill|cod/` tag gate silently dropped 37 real loads whose tag was bare
  // "COD", a typo separator (bill?Syngin, bill.Ready, bll/), or a method word
  // (Ready, Carsarrive, EZ Load) — all genuine priced loads on real lanes.
  if (!isNum(priceCell)) return null;
  const v = num(priceCell);
  if (!(v >= 50 && v <= 100000)) return null; // a real car-haul price band
  if (!route) return null;
  if (!route.split(/\s+/).some(isState)) return null; // must look like a real "City ST …" route
  // Require SOME tag text at +2 (a load always names a broker/payment); a blank +2
  // is a subtotal/continuation, not a load. parseBrokerTag handles every tag form.
  if (!brokerTag) return null;
  return { route, vehicle, price: priceCell, brokerTag, orderId };
}

/** Walk a sheet → emit one record per load (driver + pickupDate attached). The
 *  sheet is a stack of driver-blocks. A block runs from just after the previous
 *  totals row to the next totals row. Its FIRST row holds the driver name in col1.
 *  Its header rows carry the 7 day-serials, which map left-to-right to the 7 day
 *  windows; a load in window d gets day d's date. */
function parseLoadsFromSheet(rows, sheetName) {
  const recs = [];
  let blockStart = 0;
  for (let r = 0; r < rows.length; r++) {
    if (!isTotalsRow(rows[r])) continue;
    const block = { start: blockStart, end: r };

    // Driver name: a single-word personal name in the block's HEADER region (col0 or
    // col1). Position varies by block — Habibullo @ offset 0 (col1), Shako @ +2,
    // Ravshan/Maruf @ +3 (col0). Scan the first ~6 rows of the block (the header,
    // before load rows) for the first name-shaped token. NO forward-fill: each real
    // driver-block carries its own name; an unused template slot (no name) is an
    // EMPTY block with no loads, so a null driver there is correct — inheriting the
    // previous driver would mis-assign (the bug that gave Shako 1042 loads).
    let driver = null;
    const headEnd = Math.min(blockStart + 6, r);
    outer:
    for (let rr = blockStart; rr <= headEnd; rr++) {
      for (const cc of [0, 1]) {
        const cand = (rows[rr]?.[cc] || "").trim();
        if (isDriverName(cand)) { driver = cand; break outer; }
      }
    }

    // Find the block's SERIAL-HEADER row: the row carrying a date-serial at the day
    // START columns (verified: R15 has serials at c1,c6,c11,c16,c21,c26,c31 — 1:1
    // with the day windows). It can sit anywhere in the block (after the prior
    // block's subtotal strip), so scan the WHOLE block, not just the top. Then map
    // each day-window column directly to the serial in that same column → a load in
    // window d gets day d's own date, exactly. Fall back to chronological order only
    // if a column's own serial is missing.
    let dateByCol = {};
    let bestHits = 0;
    for (let rr = blockStart; rr < r; rr++) {
      const row = rows[rr] || [];
      const hit = {};
      for (const ds of DAY_STARTS) { const d = serialToDate(row[ds]); if (d) hit[ds] = d; }
      const n = Object.keys(hit).length;
      if (n > bestHits) { bestHits = n; dateByCol = hit; if (n === DAY_STARTS.length) break; }
    }
    const orderedDates = DAY_STARTS.map((ds) => dateByCol[ds]).filter(Boolean).sort();
    const dateForDay = (d) => dateByCol[DAY_STARTS[d]] ?? orderedDates[d] ?? null;

    const sheetShift = SHEET_DATE_SHIFT[sheetName] || 0;
    for (let d = 0; d < DAY_STARTS.length; d++) {
      const ds = DAY_STARTS[d];
      const pickup = shiftDate(correctYearTypo(dateForDay(d)), sheetShift);
      for (let rr = blockStart; rr < r; rr++) {
        const win = rows[rr].slice(ds, ds + 5);
        if (win.every((c) => !c)) continue;
        const rec = classifyWindow(win);
        if (!rec) continue;
        recs.push({ sheetName, driverRaw: driver, pickup, ...rec });
      }
    }
    blockStart = r + 1;
  }
  return recs;
}

// ── DB ──
const connectionString = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

async function run() {
  // 1) parse every selected sheet → records (no DB yet)
  const sheets = sheetFiles();
  const perSheet = [];
  const records = [];
  sheets.forEach((s, i) => {
    const n = i + 1;
    if (SKIP.has(n)) { perSheet.push({ n, name: s.name, loads: 0, note: "skipped" }); return; }
    if (ONLY && n !== ONLY) { perSheet.push({ n, name: s.name, loads: 0, note: "not --only-sheet" }); return; }
    const rows = parseSheet(s.file);
    const recs = parseLoadsFromSheet(rows, s.name);
    perSheet.push({ n, name: s.name, loads: recs.length, datesNull: recs.filter((r) => !r.pickup).length });
    records.push(...recs);
  });

  // 2) build the import plan: transform each record → load+financials shape
  let drivers = await prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`; return tx.driver.findMany({ where: { orgId: ORG_ID }, select: { id: true, name: true, marginPercent: true } }); });

  // Driver creation: the loadboard's own drivers (Habibullo/Shako/Ravshan/Maruf/Jose)
  // aren't in the TMS roster. On --write (unless --no-create-drivers), create each
  // missing one at DRIVER_MARGIN% so their loads attribute + settle correctly. Done
  // BEFORE the plan build so matchDriver resolves them.
  const lbDriverNames = [...new Set(records.map((r) => (r.driverRaw || "").trim()).filter(Boolean))];
  const toCreate = lbDriverNames.filter((n) => !matchDriver(n, drivers));
  if (toCreate.length) {
    console.log(`\ndrivers to create @ ${DRIVER_MARGIN}% (not in TMS roster): ${toCreate.join(", ")}`);
    if (WRITE && !NO_CREATE_DRIVERS) {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
        for (const name of toCreate) await tx.driver.create({ data: { orgId: ORG_ID, name, marginPercent: DRIVER_MARGIN, type: "Owner Operator", status: "Active" } });
      }, { timeout: 60_000, maxWait: 10_000 });
      drivers = await prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`; return tx.driver.findMany({ where: { orgId: ORG_ID }, select: { id: true, name: true, marginPercent: true } }); });
      console.log(`created ${toCreate.length} drivers.`);
    }
  }

  const unmatchedDrivers = new Set();
  const rejected = [];
  const plan = [];
  for (const rec of records) {
    const cents = toCents(rec.price);
    if (cents == null || cents <= 0) { rejected.push({ rec, why: `bad price "${rec.price}"` }); continue; }
    const { name: brokerName, method } = parseBrokerTag(rec.brokerTag);
    const customerName = (brokerName || "Unknown").trim() || "Unknown";
    const { origin, destination, needsReview } = parseRoute(rec.route);
    const driver = matchDriver(rec.driverRaw, drivers);
    if (!driver && rec.driverRaw) unmatchedDrivers.add(rec.driverRaw);
    let s;
    try { s = settle(cents, driver?.marginPercent); }
    catch (e) { rejected.push({ rec, why: e.message }); continue; } // corrupt money → skip the row, never book a bad split
    const noteParts = [];
    if (method) noteParts.push(`${method} via ${customerName}`);
    if (rec.orderId && !isNum(rec.orderId)) noteParts.push(`ref ${rec.orderId}`);
    else if (rec.orderId) noteParts.push(`order ${String(rec.orderId).replace(/\.0$/, "")}`);
    if (needsReview) noteParts.push("⚠ route needs review");
    // synthetic dedup identity → contentHash (the @@unique([orgId,contentHash]) guard).
    // MUST include orderId + vehicle: two DISTINCT cars can share the same driver +
    // day + broker + lane + price (common on a multi-car day), and without their own
    // identity in the key they'd collide → the 2nd silently dropped as a false dup.
    // A true re-import (identical across all fields) still dedupes correctly.
    const dedup = createHash("sha256").update(JSON.stringify([
      normName(rec.driverRaw), rec.pickup ?? "", normName(customerName),
      origin.toLowerCase().trim(), destination.toLowerCase().trim(), cents,
      String(rec.orderId ?? "").trim().toLowerCase(),
      (rec.vehicle ?? "").toLowerCase().trim(),
    ])).digest("hex");
    plan.push({
      customerName, brokerName: customerName, origin, destination,
      vehicleInfo: rec.vehicle || null,
      driverRaw: rec.driverRaw || "(none)", driverMatched: driver?.name ?? null,
      // deliveryDate = pickup: these are completed past hauls (the loadboard tracks
      // one haul day, not separate pickup/deliver). The revenue chart + DSO key on
      // deliveryDate (falling back to createdAt = import day when null — which is why
      // un-set deliveryDate piled all revenue on the import date). Set it so revenue
      // distributes across the real weeks.
      pickupDate: rec.pickup ? new Date(rec.pickup) : null,
      deliveryDate: rec.pickup ? new Date(rec.pickup) : null,
      dates: rec.pickup || null,
      driverId: driver?.id ?? null,
      status: STATUS,
      additionalNotes: noteParts.join(" · ") || null,
      contentHash: "lb_" + dedup,
      fin: { grossRate: s.grossRate, driverPay: s.driverPay, netProfit: s.netProfit, invoiceStatus: UNPAID ? "Pending" : "Paid", paidDate: UNPAID ? null : (rec.pickup ? new Date(rec.pickup) : null) },
    });
  }

  // 3) report
  console.log(`\nParsed ${records.length} load rows from ${sheets.length} sheets (${SKIP.size} skipped${ONLY ? `, only sheet ${ONLY}` : ""}).`);
  console.log(`PLAN: ${plan.length} loads to import · ${rejected.length} rejected (bad price) · status=${STATUS} · invoice=${UNPAID ? "Pending" : "Paid"}`);
  console.log(`\nper-sheet:`);
  for (const p of perSheet) console.log(`  ${String(p.n).padStart(2)}. ${p.name.padEnd(14)} loads=${p.loads}${p.datesNull ? ` datesNull=${p.datesNull}` : ""}${p.note ? `  (${p.note})` : ""}`);
  const review = plan.filter((p) => p.additionalNotes?.includes("needs review")).length;
  console.log(`\nroute needs-review: ${review}/${plan.length} (${Math.round((review / Math.max(plan.length, 1)) * 100)}%)`);
  // Driver distribution: loads per loadboard driver name + whether each matched a
  // TMS Driver (so we can see all 5 drivers and how many loads each carried).
  const byDriver = {};
  for (const p of plan) { const k = p.driverRaw; (byDriver[k] ??= { n: 0, matched: p.driverMatched }).n += 1; }
  console.log(`\nloads per driver (loadboard name → count, TMS match):`);
  for (const [name, info] of Object.entries(byDriver).sort((a, b) => b[1].n - a[1].n)) console.log(`  ${name.padEnd(14)} ${String(info.n).padStart(4)}  ${info.matched ? `→ ${info.matched}` : "→ (no TMS driver — driverId=null)"}`);
  if (unmatchedDrivers.size) console.log(`\n⚠ UNMATCHED DRIVERS (loads imported with driverId=null, company-keeps-all): ${[...unmatchedDrivers].join(", ")}`);
  console.log(`\nsample decoded loads:`);
  for (const p of plan.slice(0, 10)) console.log(`  • [${p.dates || "no-date"}] ${p.brokerName} | ${p.origin} → ${p.destination} | ${p.vehicleInfo || "—"} | $${(p.fin.grossRate / 100).toFixed(2)} ${p.driverId ? "(drv)" : "(no-drv)"} | ${p.additionalNotes || ""}`);
  if (rejected.length) { console.log(`\nrejected samples:`); for (const r of rejected.slice(0, 5)) console.log(`  ✗ ${r.why}  driver=${r.rec.driverRaw} route=${r.rec.route}`); }

  if (!WRITE) { console.log(`\n[DRY RUN] nothing written. Re-run with --write to create ${plan.length} loads.`); return; }

  // 4) write. CRITICAL: a Postgres tx ABORTS on the first error (a unique-violation
  // mid-tx poisons the whole block — "current transaction is aborted"), so we CANNOT
  // rely on catch(P2002)+continue inside one tx. Instead PRE-FILTER all dups BEFORE
  // inserting, so the insert loop hits zero expected errors:
  //   a) dedupe within the plan (two identical file rows → one),
  //   b) drop any contentHash already in the DB (idempotent re-run).
  // Then chunk the inserts across several smaller txns so one unexpected failure
  // can't roll back everything, and a partial run resumes cleanly (the already-
  // inserted hashes are filtered on the next run).
  const existing = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    const rows = await tx.load.findMany({ where: { orgId: ORG_ID, contentHash: { startsWith: "lb_" } }, select: { contentHash: true } });
    return new Set(rows.map((r) => r.contentHash));
  });

  // ORPHAN CLEANUP (full runs only): a lb_ load in the DB whose contentHash is NOT in
  // the current plan is STALE — it was imported under an old parse (e.g. a load whose
  // date got corrected, so its hash changed). Delete those so a corrected re-import
  // self-heals instead of leaving both the old and new row. Skipped for --only-sheet
  // (a partial plan doesn't cover every load, so it can't judge orphans).
  if (!ONLY) {
    const planHashes = new Set(plan.map((p) => p.contentHash));
    const orphans = [...existing].filter((h) => !planHashes.has(h));
    if (orphans.length) {
      console.log(`\norphan cleanup: ${orphans.length} stale lb_ loads (hash no longer in the plan) → deleting…`);
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
        const del = await tx.load.deleteMany({ where: { orgId: ORG_ID, contentHash: { in: orphans } } }); // financials cascade
        await tx.auditLog.create({ data: { orgId: ORG_ID, action: "load.import_orphan_cleanup", entityType: "Load", route: "scripts/import-loadboard.mjs", changes: JSON.stringify({ deleted: del.count }) } });
      }, { timeout: 60_000, maxWait: 10_000 });
      for (const h of orphans) existing.delete(h);
    }
  }

  const seen = new Set();
  const fresh = plan.filter((p) => { if (existing.has(p.contentHash) || seen.has(p.contentHash)) return false; seen.add(p.contentHash); return true; });
  const dupInPlan = plan.length - fresh.length;
  console.log(`\nwriting: ${fresh.length} new loads (${dupInPlan} skipped as dup/already-imported)…`);

  // pre-resolve broker customers once (name → id), so the insert loop is pure creates.
  const brokerNames = [...new Set(fresh.map((p) => p.customerName).filter((n) => n && n !== "Unknown"))];
  const customerIdByName = {};
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    for (const name of brokerNames) { const c = await tx.customer.upsert({ where: { orgId_name: { orgId: ORG_ID, name } }, create: { orgId: ORG_ID, name }, update: {}, select: { id: true } }); customerIdByName[name] = c.id; }
  }, { timeout: 120_000, maxWait: 10_000 });

  let created = 0;
  const CHUNK = 200;
  for (let i = 0; i < fresh.length; i += CHUNK) {
    const batch = fresh.slice(i, i + CHUNK);
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
      for (const p of batch) {
        await tx.load.create({
          data: {
            orgId: ORG_ID, customerName: p.customerName, customerId: customerIdByName[p.customerName] ?? null,
            origin: p.origin, destination: p.destination, vehicleInfo: p.vehicleInfo,
            pickupDate: p.pickupDate, deliveryDate: p.deliveryDate, dates: p.dates, driverId: p.driverId, status: p.status,
            additionalNotes: p.additionalNotes, contentHash: p.contentHash,
            financials: { create: { orgId: ORG_ID, grossRate: p.fin.grossRate, driverPay: p.fin.driverPay, netProfit: p.fin.netProfit, invoiceStatus: p.fin.invoiceStatus, paidDate: p.fin.paidDate } },
          },
        });
        created += 1;
      }
    }, { timeout: 120_000, maxWait: 10_000 });
    console.log(`  …${created}/${fresh.length}`);
  }

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    try {
      await tx.auditLog.create({ data: { orgId: ORG_ID, action: "load.import", entityType: "Load", route: "scripts/import-loadboard.mjs", changes: JSON.stringify({ source: "loadboard xlsx", file: FILE, created, skippedDup: dupInPlan, rejected: rejected.length, status: STATUS }) } });
    } catch (e) { console.warn(`audit write failed (import still committed): ${e?.message ?? e}`); }
  }, { timeout: 30_000, maxWait: 10_000 });

  console.log(`\n[WRITE] created ${created} loads · ${dupInPlan} skipped (dup/already-imported) · ${rejected.length} rejected · audited.`);
}

run().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); await pool.end(); });
