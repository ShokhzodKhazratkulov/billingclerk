/**
 * The REVERSE check: cash that landed and no invoice claims.
 *
 * Every other pass in this audit asks "is this invoice paid?". This one asks the question that
 * catches a silently-blind ingestion path — "did money arrive that our book never accounted
 * for?" (DEFECT_LOG C-16, standing prevention #8). It is the only check that finds a payer whose
 * remittances stopped parsing, because the cash keeps arriving whatever the parser does.
 *
 * Each bank credit is attributed at one of four grades, most-certain first:
 *   REFERENCED     — the ACH description names a load/VIN/order id we hold.
 *   AMOUNT-UNIQUE  — the payer resolves to a Customer and EXACTLY ONE of their invoices carries
 *                    that exact gross. One solution, so the attribution is honest.
 *   AMOUNT-MANY    — same, but several invoices share that amount: a real candidate set, NOT
 *                    evidence (a subset with more than one solution proves nothing).
 *   UNATTRIBUTED   — no ref, and no single invoice of that payer matches the amount. Usually a
 *                    BATCH ACH covering several loads; sometimes money nothing in the book explains.
 *
 * READ-ONLY. Writes a markdown report and (optionally) JSON.
 *
 * Usage:
 *   node .audit-build/bank-attribution.mjs --bank=<credits.json> --out=<report.md> [--json=<out.json>]
 */
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { invoiceFaceValueCents } from "@/lib/money";
import { normalizeRef, normalizePayerName } from "@/lib/recon-agent/normalize";
import { loadPayerResolution } from "@/lib/recon-agent/payer-alias-store";

function arg(name: string, fallback?: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  if (fallback !== undefined) return fallback;
  throw new Error(`missing required --${name}=`);
}
const money = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

interface BankCredit {
  date: string; amountCents: number; description: string; payerLabel: string | null;
  ref: string | null; page: number; rawRow: string; statement: string;
}

/** Reference-shaped tokens an ACH description can carry (same shapes reconcile-all reads). */
function refCandidates(description: string): string[] {
  const out = new Set<string>();
  const push = (raw?: string) => {
    if (!raw) return;
    const t = raw.trim();
    if (t.length < 4 || /^[A-Za-z]+$/.test(t)) return;
    const key = normalizeRef(t);
    if (key) out.add(key);
  };
  for (const m of description.matchAll(/\bDES:([A-Za-z0-9-]+)/g)) push(m[1]);
  for (const m of description.matchAll(/\bID:([A-Za-z0-9-]+)/g)) push(m[1]);
  for (const m of description.matchAll(/REF\*IV\*([A-Za-z0-9-]+)/g)) push(m[1]);
  for (const m of description.matchAll(/\b([A-Z]{0,3}\d{4,12})\b/g)) push(m[1]);
  return [...out];
}

type Grade = "REFERENCED" | "BATCH-MATCHED" | "AMOUNT-UNIQUE" | "AMOUNT-MANY" | "UNATTRIBUTED";

/** One remittance document the payer sent, reduced to what a bank credit can be matched on:
 *  the money it says it pays and the loads it names. */
interface DocBatch { date: string; subject: string; totals: number[]; refs: string[] }

/**
 * Resolve a BANK originator label to a Customer.
 *
 * The ACH originator name is TRUNCATED and abbreviated by the bank ("Syngin Technolog",
 * "MANHEIM US", "ACV Auctions Inc"), so the exact alias map — built from remittance documents
 * and invoices — misses nearly all of them (measured 2026-08-18: 302 of 323 unattributed credits
 * failed at payer resolution alone). A prefix/containment fallback over Customer names recovers
 * them WITHOUT writing a single alias row, and every use is labelled as the weaker match it is.
 */
function resolveBankPayer(
  label: string | null,
  exact: ReadonlyMap<string, string>,
  customerNames: ReadonlyMap<string, string>
): { customerId: string; how: "alias" | "name-prefix" } | null {
  if (!label) return null;
  const key = normalizePayerName(label);
  const direct = exact.get(key);
  if (direct) return { customerId: direct, how: "alias" };
  if (key.length < 8) return null; // too short to be distinctive — never guess
  for (const [nameKey, customerId] of customerNames) {
    if (nameKey.length < 8) continue;
    if (nameKey.startsWith(key) || key.startsWith(nameKey)) return { customerId, how: "name-prefix" };
  }
  return null;
}

async function main() {
  const bankPath = arg("bank");
  const outPath = arg("out");
  const jsonPath = arg("json", "");
  const crossfootPath = arg("crossfoot", "");
  const orgs = await prisma.organization.findMany({ select: { id: true } });
  const orgId = arg("org", "") || process.env.GMAIL_ORG_ID || (orgs.length === 1 ? orgs[0].id : "");
  if (!orgId) throw new Error("cannot resolve orgId; pass --org=<id> or set GMAIL_ORG_ID");

  const { financials, payerKeys, customers } = await withOrg(orgId, async (tx) => {
    const rows = await tx.financials.findMany({
      where: { orgId },
      select: {
        id: true, grossRate: true, invoiceAccessorialCents: true, invoiceStatus: true, paidDate: true, paidAmountCents: true,
        load: {
          select: {
            loadNumber: true, vin: true, deliveryDate: true, customerId: true,
            customer: { select: { name: true } },
            order: { select: { externalOrderId: true, vehicles: { where: { voidedAt: null }, select: { normalizedVin: true } } } },
          },
        },
      },
    });
    // Below, `grossRate` is the invoice FACE (rate + approved accessorials) — the amount a payer
    // was billed and the basis production matches on (C-67, billing audit 2026-09-10).
    const financials = rows.map((f) => ({ ...f, grossRate: invoiceFaceValueCents(f.grossRate, f.invoiceAccessorialCents) }));
    const { byNameKey } = await loadPayerResolution(tx, orgId);
    const customers = await tx.customer.findMany({ where: { orgId }, select: { id: true, name: true } });
    return { financials, payerKeys: byNameKey, customers };
  }, { isolationLevel: "RepeatableRead" });

  const byRef = new Map<string, typeof financials>();
  const addKey = (raw: string | null | undefined, f: (typeof financials)[number]) => {
    const k = normalizeRef(raw);
    if (!k) return;
    const b = byRef.get(k) ?? [];
    if (!b.some((x) => x.id === f.id)) b.push(f);
    byRef.set(k, b);
  };
  for (const f of financials) {
    addKey(f.load?.loadNumber, f);
    const n = normalizeRef(f.load?.loadNumber);
    if (n && /^\d+$/.test(n)) addKey(`10${n}`, f);
    addKey(f.load?.vin, f);
    addKey(f.load?.order?.externalOrderId, f);
    for (const v of f.load?.order?.vehicles ?? []) addKey(v.normalizedVin, f);
  }
  /** customerId → their invoices, for the amount-match arm. */
  const byCustomer = new Map<string, typeof financials>();
  for (const f of financials) {
    const cid = f.load?.customerId;
    if (!cid) continue;
    const b = byCustomer.get(cid) ?? [];
    b.push(f);
    byCustomer.set(cid, b);
  }

  const customerNames = new Map<string, string>();
  for (const c of customers) customerNames.set(normalizePayerName(c.name), c.id);

  // The payers' own remittance documents, reduced to (amount, loads) — a bank credit that equals
  // a document's total IS that document's payment, which is how a BATCH ACH gets attributed.
  const batches: DocBatch[] = [];
  if (crossfootPath) {
    const cf = JSON.parse(readFileSync(crossfootPath, "utf8")) as Array<{
      date: string | null; subject: string; lineSumCents: number; printedTotals: number[];
      rows: Array<{ ref: string; amountCents: number | null }>;
    }>;
    for (const doc of cf) {
      const totals = [...new Set([doc.lineSumCents, ...doc.printedTotals])].filter((n) => n > 0);
      if (totals.length === 0) continue;
      batches.push({
        date: (doc.date ?? "").slice(0, 10),
        subject: doc.subject,
        totals,
        refs: doc.rows.map((r) => r.ref),
      });
    }
  }
  const daysApart = (a: string, b: string) =>
    Math.abs((new Date(a).getTime() - new Date(b).getTime()) / 86_400_000);

  const credits = JSON.parse(readFileSync(bankPath, "utf8")) as BankCredit[];
  interface Row { credit: BankCredit; grade: Grade; detail: string; loads: string[]; customer: string | null }
  const rows: Row[] = [];

  for (const c of credits) {
    const hits = refCandidates(c.description).flatMap((k) => byRef.get(k) ?? []);
    const unique = [...new Map(hits.map((f) => [f.id, f])).values()];
    if (unique.length > 0) {
      rows.push({
        credit: c, grade: "REFERENCED",
        detail: `ACH names ${unique.map((f) => f.load?.loadNumber ?? "?").join(", ")}`,
        loads: unique.map((f) => f.load?.loadNumber ?? "?"),
        customer: unique[0].load?.customer?.name ?? null,
      });
      continue;
    }
    // A batch ACH equals the TOTAL of a remittance document the payer sent around the same time.
    const batch = batches.find((b) => b.totals.includes(c.amountCents) && b.date && daysApart(b.date, c.date) <= 14);
    if (batch) {
      rows.push({
        credit: c, grade: "BATCH-MATCHED",
        detail: `equals the total of "${batch.subject.slice(0, 70)}" (${batch.date}), which names ${batch.refs.length} load(s)`,
        loads: batch.refs, customer: null,
      });
      continue;
    }
    const resolved = resolveBankPayer(c.payerLabel, payerKeys, customerNames);
    const customerId = resolved?.customerId ?? null;
    const mine = customerId ? byCustomer.get(customerId) ?? [] : [];
    const exact = mine.filter((f) => f.grossRate === c.amountCents);
    const customerName = mine[0]?.load?.customer?.name ?? null;
    if (exact.length === 1) {
      rows.push({
        credit: c, grade: "AMOUNT-UNIQUE",
        detail: `exactly one ${customerName ?? "payer"} invoice carries ${money(c.amountCents)}: load ${exact[0].load?.loadNumber ?? "?"} (${exact[0].invoiceStatus}) — payer matched by ${resolved?.how}`,
        loads: [exact[0].load?.loadNumber ?? "?"], customer: customerName,
      });
    } else if (exact.length > 1) {
      rows.push({
        credit: c, grade: "AMOUNT-MANY",
        detail: `${exact.length} ${customerName ?? "payer"} invoices carry ${money(c.amountCents)} — a candidate set, not evidence`,
        loads: exact.map((f) => f.load?.loadNumber ?? "?"), customer: customerName,
      });
    } else {
      rows.push({
        credit: c, grade: "UNATTRIBUTED",
        detail: customerId
          ? `payer resolves to ${customerName}, but no single invoice of theirs is ${money(c.amountCents)} (likely a batch ACH)`
          : `payer "${c.payerLabel ?? "?"}" resolves to no Customer`,
        loads: [], customer: customerName,
      });
    }
  }

  const tally = (g: Grade) => rows.filter((r) => r.grade === g);
  const sum = (rs: Row[]) => rs.reduce((s, r) => s + r.credit.amountCents, 0);
  const md: string[] = [];
  md.push("# The reverse check — cash that landed, and what claims it\n");
  md.push(`Statements parsed: **${new Set(credits.map((c) => c.statement)).size}** · credits **${credits.length}** · total **${money(sum(rows))}** · window ${credits[0]?.date} → ${credits[credits.length - 1]?.date}\n`);
  md.push("| Grade | Credits | Amount | Meaning |\n|---|---|---|---|");
  const meaning: Record<Grade, string> = {
    "REFERENCED": "the ACH itself names a load we hold",
    "BATCH-MATCHED": "equals the total of a remittance document the payer sent, which names its loads",
    "AMOUNT-UNIQUE": "one invoice of that payer carries exactly this amount",
    "AMOUNT-MANY": "several invoices share the amount — a candidate set, NOT evidence",
    "UNATTRIBUTED": "no ref and no single-invoice amount match — usually a batch ACH",
  };
  for (const g of ["REFERENCED", "BATCH-MATCHED", "AMOUNT-UNIQUE", "AMOUNT-MANY", "UNATTRIBUTED"] as Grade[]) {
    md.push(`| ${g} | ${tally(g).length} | ${money(sum(tally(g)))} | ${meaning[g]} |`);
  }
  md.push("");
  md.push("## UNATTRIBUTED, largest first\n");
  md.push("A batch ACH belongs here by construction — the grade is a QUESTION, not an accusation. What matters is a payer whose cash appears here month after month while their remittances parse to nothing.\n");
  md.push("| Date | Payer | Amount | Statement · page | Why |\n|---|---|---|---|---|");
  for (const r of tally("UNATTRIBUTED").sort((a, b) => b.credit.amountCents - a.credit.amountCents).slice(0, 40)) {
    md.push(`| ${r.credit.date} | ${r.credit.payerLabel ?? "?"} | ${money(r.credit.amountCents)} | ${r.credit.statement} p.${r.credit.page} | ${r.detail} |`);
  }
  md.push("");
  md.push("## Unattributed cash by payer\n");
  const byPayer = new Map<string, { n: number; cents: number }>();
  for (const r of tally("UNATTRIBUTED")) {
    const k = r.credit.payerLabel ?? "(none)";
    const b = byPayer.get(k) ?? { n: 0, cents: 0 };
    byPayer.set(k, { n: b.n + 1, cents: b.cents + r.credit.amountCents });
  }
  md.push("| Payer | Credits | Amount |\n|---|---|---|");
  for (const [k, v] of [...byPayer.entries()].sort((a, b) => b[1].cents - a[1].cents)) {
    md.push(`| ${k} | ${v.n} | ${money(v.cents)} |`);
  }
  // ── Cash vs booked, per payer ─────────────────────────────────────────────────────────────
  // The per-credit grades above cannot attribute a batch ACH whose remittance document we never
  // archived, so most cash lands in UNATTRIBUTED by construction — that number alone means very
  // little. THIS table is the honest aggregate: for each payer, the cash their ACHs actually
  // delivered inside the statement window versus the invoices we marked Paid with a paidDate in
  // the same window. A payer whose cash badly exceeds what we booked is where unbooked money
  // hides; the reverse (booked > cash) is normal — those invoices were paid before the window,
  // by cheque, or through a payer name the bank prints differently.
  const windowStart = credits.reduce((min, c) => (c.date < min ? c.date : min), credits[0]?.date ?? "");
  const windowEnd = credits.reduce((max, c) => (c.date > max ? c.date : max), credits[0]?.date ?? "");
  const cashByCustomer = new Map<string, number>();
  const cashUnresolved = new Map<string, number>();
  for (const c of credits) {
    const r = resolveBankPayer(c.payerLabel, payerKeys, customerNames);
    if (r) cashByCustomer.set(r.customerId, (cashByCustomer.get(r.customerId) ?? 0) + c.amountCents);
    else cashUnresolved.set(c.payerLabel ?? "(none)", (cashUnresolved.get(c.payerLabel ?? "(none)") ?? 0) + c.amountCents);
  }
  const bookedByCustomer = new Map<string, number>();
  let paidNoDate = 0;
  for (const f of financials) {
    if (f.invoiceStatus !== "Paid") continue;
    const cid = f.load?.customerId;
    if (!cid) continue;
    if (!f.paidDate) { paidNoDate++; continue; }
    const day = f.paidDate.toISOString().slice(0, 10);
    if (day < windowStart || day > windowEnd) continue;
    bookedByCustomer.set(cid, (bookedByCustomer.get(cid) ?? 0) + (f.paidAmountCents ?? f.grossRate));
  }
  const nameOf = new Map([...customers.map((c) => [c.id, c.name] as const)]);
  md.push("");
  md.push(`## Cash vs booked, by payer (${windowStart} → ${windowEnd})\n`);
  md.push(`Paid invoices carrying NO paidDate and therefore outside this comparison: **${paidNoDate}**.\n`);
  md.push("| Payer | Bank cash in window | Invoices booked Paid in window | Difference |\n|---|---|---|---|");
  const allIds = new Set([...cashByCustomer.keys(), ...bookedByCustomer.keys()]);
  const perPayer = [...allIds].map((id) => ({
    id, name: nameOf.get(id) ?? id,
    cash: cashByCustomer.get(id) ?? 0,
    booked: bookedByCustomer.get(id) ?? 0,
  })).sort((a, b) => (b.cash - b.booked) - (a.cash - a.booked));
  for (const p of perPayer) {
    md.push(`| ${p.name} | ${money(p.cash)} | ${money(p.booked)} | ${p.cash - p.booked >= 0 ? "+" : ""}${money(p.cash - p.booked)} |`);
  }
  md.push("");
  md.push("### The same table, grouped by payer FAMILY\n");
  md.push("Grouped on the first word of the Customer name — a deliberately crude key, stated as such — because " +
    "one broker split across several Customer records shows up as cash on one row and invoices on another " +
    "(ACV is three records, CarsArrive two, Preowned two). A family with materially more CASH than BOOKED is " +
    "where unbooked money hides; the reverse usually means the payer pays through an intermediary the bank " +
    "prints differently (Superdispatch, SuperPay, uShip), by cheque, or before the window.\n");
  // The RAW name's first word (normalizePayerName strips spaces, so it cannot be split on).
  const famKey = (name: string) => (name.trim().split(/\s+/)[0] ?? name).replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const fam = new Map<string, { cash: number; booked: number; names: Set<string> }>();
  for (const p of perPayer) {
    const k = famKey(p.name);
    const b = fam.get(k) ?? { cash: 0, booked: 0, names: new Set<string>() };
    b.cash += p.cash; b.booked += p.booked; b.names.add(p.name);
    fam.set(k, b);
  }
  md.push("| Family | Customer records | Bank cash | Booked Paid | Difference |\n|---|---|---|---|---|");
  for (const [k, v] of [...fam.entries()].sort((a, b) => (b[1].cash - b[1].booked) - (a[1].cash - a[1].booked))) {
    if (v.cash - v.booked === 0) continue;
    md.push(`| ${k} | ${[...v.names].join(" · ")} | ${money(v.cash)} | ${money(v.booked)} | ${v.cash - v.booked >= 0 ? "+" : ""}${money(v.cash - v.booked)} |`);
  }

  md.push("");
  md.push("### Bank payer labels that resolve to NO Customer\n");
  md.push("Cash from a name the book cannot place. Each is either a payer under a different Customer name, an owner transfer, or genuinely unknown money.\n");
  md.push("| Bank label | Cash in window |\n|---|---|");
  for (const [label, cents] of [...cashUnresolved.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30)) {
    md.push(`| ${label} | ${money(cents)} |`);
  }

  writeFileSync(outPath, md.join("\n"));
  if (jsonPath) writeFileSync(jsonPath, JSON.stringify(rows, null, 2));
  console.error(`[bank-attribution] ${credits.length} credits → ${outPath}`);
  for (const g of ["REFERENCED", "BATCH-MATCHED", "AMOUNT-UNIQUE", "AMOUNT-MANY", "UNATTRIBUTED"] as Grade[]) {
    console.error(`[bank-attribution] ${g}: ${tally(g).length} credits, ${money(sum(tally(g)))}`);
  }
}

main().then(() => process.exit(0)).catch((err) => { console.error(err); process.exit(1); });
