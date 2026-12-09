/**
 * READ-ONLY audit: origin/destination formatting quality on imported loadboard
 * loads (contentHash LIKE 'lb_%'). Mirrors the DB/RLS plumbing of
 * scripts/query-loadboard-landed.mjs (PrismaClient + PrismaPg + pg,
 * sslmode=verify-full, app.current_org GUC inside a $transaction for RLS).
 *
 * Does NOT modify any data — it only reads origin/destination and proposes a
 * normalizer (printed as before→after previews). Nothing is written back.
 *
 *   node --env-file=.env scripts/assess-loadboard-geo-formatting.mjs
 */
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

const ORG_ID = process.env.ORG_ID || "org_default";
const connectionString = process.env.DATABASE_URL?.replace("sslmode=require", "sslmode=verify-full");
const pool = new pg.Pool({ connectionString, max: 4, connectionTimeoutMillis: 10_000 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

// ── Proposed SAFE normalizer ─────────────────────────────────────────────────
// Rules (formatting only — NEVER invents spelling fixes):
//   1. Collapse all runs of whitespace to a single space; trim ends.
//   2. If the value ends in a bare 2-letter state token preceded by a space but
//      no comma ("Doyletown PA"), insert ", " before the state ("Doyletown, PA").
//   3. Normalize the separator before the state to exactly ", " (comma+space),
//      even if the source had ",PA" or " ,  PA".
//   4. Title-case each word of the CITY portion (the part before the state),
//      lowercasing the rest of each word: "moosic" -> "Moosic", "ST louis" ->
//      "St Louis". Small connector words and hyphen/slash/apostrophe segments
//      are handled so "winston-salem" -> "Winston-Salem", "o'fallon" ->
//      "O'Fallon". The 2-letter state is always upper-cased.
//   5. Spelling is left untouched: "Shinston" stays "Shinston", "Windor" stays
//      "Windor". We only fix CASE, COMMA, and WHITESPACE — not dictionary spelling.
const US_STATE = /^[A-Za-z]{2}$/;

function titleCaseWord(w) {
  // Preserve internal separators - and / and ' by title-casing each segment.
  return w
    .split(/([-/'])/)
    .map((seg) => {
      if (seg === "-" || seg === "/" || seg === "'") return seg;
      if (seg.length === 0) return seg;
      return seg[0].toUpperCase() + seg.slice(1).toLowerCase();
    })
    .join("");
}

function normalizeGeo(raw) {
  if (raw == null) return raw;
  // (1) collapse whitespace
  let s = String(raw).replace(/\s+/g, " ").trim();
  if (s === "") return s;

  // Split off a trailing 2-letter state token if present. Accept these shapes
  // for the boundary between city and state:
  //   "City, ST" | "City,ST" | "City ST" | "City , ST"
  // We look at the LAST comma-or-space-delimited token; if it's 2 letters, it's
  // the state. Everything before it is the city.
  let city = s;
  let state = null;

  const commaIdx = s.lastIndexOf(",");
  if (commaIdx !== -1) {
    const after = s.slice(commaIdx + 1).trim();
    const before = s.slice(0, commaIdx).trim();
    if (US_STATE.test(after)) {
      city = before;
      state = after.toUpperCase();
    }
  }
  if (state === null) {
    // no usable comma — check a trailing " XX" token
    const m = s.match(/^(.*\S)\s+([A-Za-z]{2})$/);
    if (m) {
      city = m[1].trim();
      state = m[2].toUpperCase();
    }
  }

  // (4) title-case the city words
  const cityTitled = city
    .split(" ")
    .filter((w) => w.length > 0)
    .map(titleCaseWord)
    .join(" ");

  // (2)(3) rejoin with exactly ", " before the state
  return state ? `${cityTitled}, ${state}` : cityTitled;
}

// ── Problem classifiers (for counting) ───────────────────────────────────────
function hasDoubleSpace(s) {
  return /\s{2,}/.test(s) || /^\s|\s$/.test(s); // double space OR leading/trailing ws
}
function lacksCommaBeforeState(s) {
  // "ends in a 2-letter state token but there is no comma immediately before it"
  // We treat any value whose last whitespace-delimited token is a 2-letter
  // state, AND which contains no comma, as lacking the comma.
  const trimmed = s.trim().replace(/\s+/g, " ");
  if (trimmed.includes(",")) return false;
  const m = trimmed.match(/\s([A-Za-z]{2})$/);
  return !!m;
}
function isAllLower(cityPart) {
  // all-lowercase: has at least one a-z letter and no A-Z letters
  return /[a-z]/.test(cityPart) && !/[A-Z]/.test(cityPart);
}
function isMixedCaseWrong(cityPart) {
  // Mixed/wrong-case: not all-lower, but at least one word is not in proper
  // Title-Case (e.g. "MOOSIC", "moosic PA"->city "moosic", "St. louis",
  // "new York"). We compare each city word to its title-cased form.
  if (cityPart.trim() === "") return false;
  const words = cityPart.trim().replace(/\s+/g, " ").split(" ");
  let sawUpper = false;
  let sawWrong = false;
  for (const w of words) {
    if (/[A-Z]/.test(w)) sawUpper = true;
    if (w !== titleCaseWord(w)) sawWrong = true;
  }
  return sawUpper && sawWrong; // wrong-cased but not the all-lowercase bucket
}

// Extract just the city portion (before a trailing state token) for case checks.
function cityPortion(s) {
  const t = s.trim().replace(/\s+/g, " ");
  const commaIdx = t.lastIndexOf(",");
  if (commaIdx !== -1) {
    const after = t.slice(commaIdx + 1).trim();
    if (US_STATE.test(after)) return t.slice(0, commaIdx).trim();
  }
  const m = t.match(/^(.*\S)\s+([A-Za-z]{2})$/);
  if (m) return m[1].trim();
  return t;
}

async function run() {
  const loads = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_org', ${ORG_ID}, true)`;
    return tx.load.findMany({
      where: { orgId: ORG_ID, contentHash: { startsWith: "lb_" } },
      select: { origin: true, destination: true },
    });
  });

  // Flatten into a single stream of (kind, value) place values.
  const values = [];
  for (const l of loads) {
    if (l.origin != null) values.push({ kind: "origin", v: l.origin });
    if (l.destination != null) values.push({ kind: "destination", v: l.destination });
  }
  const total = values.length;

  // (2) counts
  let cAllLower = 0, cMixedWrong = 0, cNoComma = 0, cDoubleSpace = 0, cChanged = 0, cAbbrevOnly = 0;
  for (const { v } of values) {
    const city = cityPortion(v);
    if (isAllLower(city)) cAllLower++;
    else if (isMixedCaseWrong(city)) {
      cMixedWrong++;
      // how many of the mixed-case hits are ONLY a caps abbreviation like TWP/ST
      // (re-casing those to Twp/St is the only change)?
      if (/\b(TWP|ST|MT|PT)\b/.test(city)) cAbbrevOnly++;
    }
    if (lacksCommaBeforeState(v)) cNoComma++;
    if (hasDoubleSpace(v)) cDoubleSpace++;
    if (normalizeGeo(v) !== v) cChanged++;
  }

  // (1) Sample 30 DISTINCT values (origin+destination pooled) — bias toward ones
  // that actually have a formatting problem so the variety is visible.
  const distinct = [...new Set(values.map((x) => x.v))];
  const problem = distinct.filter((v) => normalizeGeo(v) !== v);
  const clean = distinct.filter((v) => normalizeGeo(v) === v);
  const sample = [...problem.slice(0, 24), ...clean.slice(0, 6)].slice(0, 30);

  // (3) 8 before→after examples on REAL values — pick for VARIETY (lowercase,
  // all-caps/abbrev, multi-word) and include a typo-bearing value to prove the
  // normalizer leaves spelling untouched.
  const after = (v) => normalizeGeo(v);
  const pick = (pred) => problem.find((v) => pred(v) && after(v) !== v);
  const candidates = [
    pick((v) => isAllLower(cityPortion(v))),                                  // lowercase city
    pick((v) => /TWP/.test(v)),                                               // all-caps abbrev TWP
    pick((v) => /pA$|PA$/.test(v) && /[a-z]{4,}/.test(cityPortion(v).split(" ")[0]) && cityPortion(v) !== cityPortion(v).toUpperCase()),
    pick((v) => /^(Shinnston|Morgentown|Plymoth|Baver|Corapolis|Gibertsville|Nayonne|Windor)/i.test(v)), // typo preserved
    pick((v) => cityPortion(v).split(" ").length >= 2),                       // multi-word city
    pick((v) => /pA$/.test(v)),                                               // lowercased state "pA"
  ].filter(Boolean);
  const beforeAfter = [];
  const seen = new Set();
  for (const v of [...candidates, ...problem]) {
    const a = after(v);
    if (a === v) continue;
    if (seen.has(v)) continue;
    seen.add(v);
    beforeAfter.push({ before: v, after: a });
    if (beforeAfter.length >= 8) break;
  }

  // ── report ──
  console.log(`\n=== ORIGIN/DESTINATION FORMATTING AUDIT (org=${ORG_ID}, contentHash LIKE 'lb_%') — READ-ONLY ===\n`);
  console.log(`loads scanned:                 ${loads.length}`);
  console.log(`place values (origin+dest):    ${total}`);
  console.log(`distinct place values:         ${distinct.length}\n`);

  console.log(`(1) SAMPLE — 30 distinct origin/destination values (formatting variety):`);
  for (const v of sample) console.log(`    ${JSON.stringify(v)}`);

  console.log(`\n(2) FORMATTING-PROBLEM COUNTS (of ${total} place values):`);
  console.log(`    all-lowercase city:                 ${cAllLower}`);
  console.log(`    mixed-/wrong-case city:             ${cMixedWrong}  (of these ${cAbbrevOnly} are caps abbrev like TWP/ST/MT)`);
  console.log(`    lacks comma before 2-letter state:  ${cNoComma}`);
  console.log(`    has double/edge whitespace:         ${cDoubleSpace}`);
  console.log(`    total that would change on normalize: ${cChanged}`);

  console.log(`\n(3) PROPOSED NORMALIZER — 8 before→after examples (real values):`);
  for (const { before, after } of beforeAfter) {
    console.log(`    ${JSON.stringify(before)}  ->  ${JSON.stringify(after)}`);
  }
  console.log("");
}

run().catch((e) => { console.error(e); process.exitCode = 1; }).finally(async () => { await prisma.$disconnect(); await pool.end(); });
