/**
 * THE EXHAUSTIVE PASS — every piece of evidence against every open invoice.
 *
 * WHY THIS EXISTS (owner-caught 2026-08-03): the earlier passes worked PAYER BY PAYER. Each
 * time a payer's format was found broken, a bespoke parser was written for that payer and its
 * output was booked. Coverage therefore tracked which payers had been INVESTIGATED, not what
 * the evidence actually said — and the bank leg, which had already identified payments by the
 * load number printed in the ACH addenda, was never wired into booking at all. Three invoices
 * whose ACH literally names them ($1,850) were reported as paid on day one and left open.
 *
 * This runs the other way round: collect EVERY claim from EVERY channel, then reconcile the
 * whole set against the whole open book, and report every open invoice that any channel says
 * was paid — regardless of who the payer is or whether anyone wrote a parser for them.
 *
 * CHANNELS
 *   A. BANK — every credit in the statement(s). Attribution, strongest first:
 *        A1 the ACH addenda names a load reference (DES:/ID:/REF*IV*) → that load;
 *        A2 the credit's amount equals an open invoice's gross AND the payer name matches.
 *   B. EMAIL — every remittance line the production adapters extracted from the swept mail,
 *      matched by the production normalized-ref key.
 *
 * TIERS (what a human should do, not what a script decided)
 *   CONFIRMED  — a channel names the load AND the amount equals the invoice gross. Bookable.
 *   STRONG     — amount + payer agree but nothing names the load. Confirm, then book.
 *   PARTIAL    — the load is named but the amount differs (short/over-pay). Human decides.
 *   NONE       — no evidence in any channel. NOT the same as "unpaid" — see the coverage note.
 *
 * READ-ONLY. Emits a markdown report plus a claims file the booking script can consume.
 *
 * Usage:
 *   node .audit-build/reconcile-all.mjs --emails=… --bank=… --out=…md --claims=…json
 */
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import prisma from "@/lib/db";
import { normalizeRef, normalizePayerName } from "@/lib/recon-agent/normalize";
import { loadPayerResolution } from "@/lib/recon-agent/payer-alias-store";
import { withOrg } from "@/lib/with-org";
import { invoiceFaceValueCents } from "@/lib/money";

function arg(name: string, fallback?: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  if (fallback !== undefined) return fallback;
  throw new Error(`missing required --${name}=`);
}
const money = (c: number | null | undefined) =>
  c === null || c === undefined ? "—" : `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

interface BankDeposit {
  date: string; amountCents: number; description: string;
  payerLabel?: string | null; page?: number; statement?: string;
}
interface SweptEmail {
  date: string | null; subject: string; from: string;
  lines: { payerLabel: string; claimedRef: string; normalizedRef: string; amountCents: number | null; parsedBy: string }[];
}

/** Reference tokens an ACH description can carry. Same extraction the bank pass uses. */
function bankRefCandidates(description: string): string[] {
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
  // A bare token that looks like one of OUR load numbers, anywhere in the description.
  for (const m of description.matchAll(/\b([A-Z]{0,3}\d{4,12})\b/g)) push(m[1]);
  return [...out];
}

interface Finding {
  loadNumber: string;
  customer: string;
  status: string;
  grossCents: number;
  delivered: string | null;
  tier: "CONFIRMED" | "STRONG" | "PARTIAL";
  channel: string;
  paidCents: number | null;
  reference: string;
  detail: string;
  /** Where the money landed / was claimed — carried into the booking claim so the audit row
   *  cites the statement page or the message, not just a tier name. */
  paidDate?: string | null;
  citation?: { statement?: string; page?: number; description?: string; subject?: string; sentAt?: string | null };
}

async function main() {
  const emailsPath = arg("emails");
  const bankPath = arg("bank", "");
  const outPath = arg("out");
  const claimsPath = arg("claims", "");
  const orgArg = arg("org", "");
  const orgs = await prisma.organization.findMany({ select: { id: true, name: true } });
  const orgId = orgArg || process.env.GMAIL_ORG_ID || (orgs.length === 1 ? orgs[0].id : "");
  if (!orgId) throw new Error("cannot resolve orgId; pass --org=<id> or set GMAIL_ORG_ID");

  const { financials, payerKeys } = await withOrg(
    orgId,
    async (tx) => {
      const financials = await tx.financials.findMany({
        where: { orgId },
        select: {
          id: true, grossRate: true, invoiceAccessorialCents: true, invoiceStatus: true,
          load: {
            select: {
              loadNumber: true, vin: true, deliveryDate: true, pickupDate: true, createdAt: true,
              customer: { select: { id: true, name: true } },
              order: { select: { externalOrderId: true, vehicles: { where: { voidedAt: null }, select: { normalizedVin: true } } } },
            },
          },
        },
      });
      const { byNameKey } = await loadPayerResolution(tx, orgId);
      return { financials, payerKeys: byNameKey };
    },
    { isolationLevel: "RepeatableRead" }
  );
  // The amount a payer was billed is the invoice FACE (haul rate + approved accessorials), the
  // same basis production's matcher uses — never the bare settlement gross (C-67, 2026-09-10).
  const face = (f: (typeof financials)[number]) => invoiceFaceValueCents(f.grossRate, f.invoiceAccessorialCents);
  // A credit can only pay work that existed: a bank line dated before the load was picked up
  // (or created) is a coincidence of amounts, not evidence (2026-09-10: an April MANHEIM $1,000
  // was offered as STRONG evidence for an August load).
  const earliestPayable = (f: (typeof financials)[number]) =>
    (f.load?.pickupDate ?? f.load?.createdAt)?.toISOString().slice(0, 10) ?? "0000-00-00";
  const open = financials.filter((f) => f.invoiceStatus !== "Paid");

  // Every key any payer might print, mapped to its invoice. Paid rows are indexed too so a
  // claim landing on an already-paid invoice is recognised rather than reported as unmatched.
  const byKey = new Map<string, typeof financials>();
  const addKey = (raw: string | null | undefined, f: (typeof financials)[number]) => {
    const k = normalizeRef(raw);
    if (!k) return;
    const b = byKey.get(k) ?? [];
    if (!b.some((x) => x.id === f.id)) b.push(f);
    byKey.set(k, b);
  };
  for (const f of financials) {
    addKey(f.load?.loadNumber, f);
    const n = normalizeRef(f.load?.loadNumber);
    if (n && /^\d+$/.test(n)) addKey(`10${n}`, f);
    addKey(f.load?.vin, f);
    addKey(f.load?.order?.externalOrderId, f);
    for (const v of f.load?.order?.vehicles ?? []) addKey(v.normalizedVin, f);
  }

  const findings: Finding[] = [];
  const seen = new Set<string>();
  const record = (
    f: (typeof financials)[number],
    t: Finding["tier"],
    channel: string,
    paid: number | null,
    ref: string,
    detail: string,
    paidDate?: string | null,
    citation?: Finding["citation"]
  ) => {
    if (f.invoiceStatus === "Paid") return;
    const key = `${f.id}|${t}|${ref}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({
      loadNumber: f.load?.loadNumber ?? "?",
      customer: f.load?.customer?.name ?? "?",
      status: f.invoiceStatus,
      grossCents: face(f),
      delivered: f.load?.deliveryDate ? f.load.deliveryDate.toISOString().slice(0, 10) : null,
      tier: t, channel, paidCents: paid, reference: ref, detail, paidDate, citation,
    });
  };

  // ── CHANNEL A: the bank ─────────────────────────────────────────────────────────────
  let bank: BankDeposit[] = [];
  if (bankPath) {
    bank = JSON.parse(readFileSync(bankPath, "utf8")) as BankDeposit[];
    for (const d of bank) {
      const where = `${d.statement ?? "statement"} p.${d.page ?? "?"} · ${d.date}`;
      // A1 — the ACH names a load.
      const hits = bankRefCandidates(d.description)
        .flatMap((r) => byKey.get(r) ?? [])
        .filter((f, i, arr) => arr.findIndex((x) => x.id === f.id) === i);
      if (hits.length === 1) {
        const f = hits[0];
        const cite = { statement: d.statement, page: d.page, description: d.description };
        if (d.amountCents === face(f))
          record(f, "CONFIRMED", "bank", d.amountCents, `ACH ${d.date}`,
            `the ACH addenda names this load and the credit equals the invoice exactly — ${where}: "${d.description.slice(0, 90)}"`,
            d.date, cite);
        else
          record(f, "PARTIAL", "bank", d.amountCents, `ACH ${d.date}`,
            `the ACH names this load but paid ${money(d.amountCents)} against a ${money(face(f))} invoice — ${where}`,
            d.date, cite);
        continue;
      }
      // A2 — amount + payer agree, nothing names the load.
      const depKey = normalizePayerName(d.payerLabel ?? "");
      if (!depKey) continue;
      const payerCustomerId = payerKeys.get(depKey);
      if (!payerCustomerId) continue;
      const cands = open.filter((f) => {
        if (face(f) !== d.amountCents) return false;
        if (d.date < earliestPayable(f)) return false;
        return f.load?.customer?.id === payerCustomerId;
      });
      if (cands.length === 1)
        record(cands[0], "STRONG", "bank", d.amountCents, `ACH ${d.date}`,
          `credit from "${d.payerLabel}" equals this invoice's gross and the payer matches, but the ACH carries no load reference — ${where}`,
          d.date, { statement: d.statement, page: d.page, description: d.description });
    }
  }

  // ── CHANNEL B: email ────────────────────────────────────────────────────────────────
  const emailDoc = JSON.parse(readFileSync(emailsPath, "utf8")) as { emails: SweptEmail[] };
  for (const e of emailDoc.emails) {
    for (const l of e.lines) {
      const hits = byKey.get(l.normalizedRef) ?? [];
      if (hits.length !== 1 || l.amountCents === null) continue;
      const f = hits[0];
      const where = `${e.date?.slice(0, 10) ?? "?"} "${e.subject.slice(0, 60)}"`;
      const cite = { subject: e.subject, sentAt: e.date };
      if (l.amountCents === face(f))
        record(f, "CONFIRMED", "email", l.amountCents, l.parsedBy,
          `a remittance names this load for exactly the invoice amount — ${where}`, e.date, cite);
      else
        record(f, "PARTIAL", "email", l.amountCents, l.parsedBy,
          `a remittance names this load but for ${money(l.amountCents)} against a ${money(face(f))} invoice — ${where}`, e.date, cite);
    }
  }

  // ── report ──────────────────────────────────────────────────────────────────────────
  const order = { CONFIRMED: 0, STRONG: 1, PARTIAL: 2 } as const;
  findings.sort((a, b) => order[a.tier] - order[b.tier] || b.grossCents - a.grossCents);
  const tier = (t: Finding["tier"]) => findings.filter((f) => f.tier === t);
  const uniqueLoads = (list: Finding[]) => new Set(list.map((f) => f.loadNumber)).size;
  const sum = (list: Finding[]) => {
    const byLoad = new Map<string, number>();
    for (const f of list) byLoad.set(f.loadNumber, f.grossCents);
    return [...byLoad.values()].reduce((n, v) => n + v, 0);
  };

  const withEvidence = new Set(findings.map((f) => f.loadNumber));
  const noEvidence = open.filter((f) => !withEvidence.has(f.load?.loadNumber ?? "?"));

  const md: string[] = [];
  md.push("# Every channel against every open invoice", "");
  md.push(
    `Built evidence-first: **${bank.length} bank credits** and **${emailDoc.emails.reduce((n, e) => n + e.lines.length, 0)} remittance lines** from ${emailDoc.emails.length} emails, reconciled against all **${open.length} open invoices** — not payer by payer.`,
    ""
  );
  md.push("| Tier | Invoices | Amount | What it means |");
  md.push("|---|---|---|---|");
  md.push(`| **CONFIRMED** | ${uniqueLoads(tier("CONFIRMED"))} | ${money(sum(tier("CONFIRMED")))} | a channel names the load and the amount equals the invoice — bookable |`);
  md.push(`| STRONG | ${uniqueLoads(tier("STRONG"))} | ${money(sum(tier("STRONG")))} | amount + payer agree, nothing names the load — confirm first |`);
  md.push(`| PARTIAL | ${uniqueLoads(tier("PARTIAL"))} | ${money(sum(tier("PARTIAL")))} | the load is named but the amount differs — human decides |`);
  md.push(`| no evidence | ${noEvidence.length} | ${money(noEvidence.reduce((n, f) => n + face(f), 0))} | nothing found in any channel — NOT proof of non-payment |`);
  md.push("");

  for (const t of ["CONFIRMED", "STRONG", "PARTIAL"] as const) {
    const group = tier(t);
    if (!group.length) continue;
    md.push(`## ${t} (${group.length})`, "");
    md.push("| Load | Customer | Status | Invoice | Paid | Channel | Evidence |");
    md.push("|---|---|---|---|---|---|---|");
    for (const f of group)
      md.push(`| ${f.loadNumber} | ${f.customer.replace(/\|/g, "/")} | ${f.status} | ${money(f.grossCents)} | ${money(f.paidCents)} | ${f.channel} | ${f.detail.replace(/\|/g, "/")} |`);
    md.push("");
  }

  md.push(`## No evidence in any channel (${noEvidence.length})`, "");
  md.push("These are the invoices nothing speaks to. That is a COVERAGE statement, not a verdict: the statement window, brokers who never email a remittance, and cheque deposits all leave real payments invisible here.", "");
  md.push("| Load | Customer | Status | Amount | Delivered |");
  md.push("|---|---|---|---|---|");
  for (const f of noEvidence.sort((a, b) => face(b) - face(a)))
    md.push(`| ${f.load?.loadNumber ?? "?"} | ${(f.load?.customer?.name ?? "?").replace(/\|/g, "/")} | ${f.invoiceStatus} | ${money(face(f))} | ${f.load?.deliveryDate?.toISOString().slice(0, 10) ?? "?"} |`);

  writeFileSync(outPath, md.join("\n"));

  if (claimsPath) {
    // CONFIRMED only — one claim per load, carrying where it came from.
    const byLoad = new Map<string, Finding>();
    for (const f of tier("CONFIRMED")) if (!byLoad.has(f.loadNumber)) byLoad.set(f.loadNumber, f);
    const claims = [...byLoad.values()].map((f) => ({
      loadNumber: f.loadNumber,
      amountCents: f.grossCents,
      reference: f.reference,
      paidDate: f.paidDate ?? null,
      proof: `${f.channel} · ${f.detail}`,
      evidence: {
        // For a bank-channel claim the citation IS the statement line: file, page, and the
        // verbatim ACH description that names the load.
        subject: f.citation?.subject ?? `Bank credit ${f.paidDate ?? ""}`,
        from: f.channel === "bank" ? `${f.citation?.statement ?? "statement"} page ${f.citation?.page ?? "?"}` : f.channel,
        sourceRow: f.citation?.description ?? f.detail,
        parsedBy: f.channel === "bank" ? "bank-statement-ach-addenda" : f.reference,
        messageId: null,
        sentAt: f.citation?.sentAt ?? f.paidDate ?? null,
        attachment: f.citation?.statement ?? null,
      },
    }));
    writeFileSync(claimsPath, JSON.stringify(claims, null, 2));
    console.error(`[all] ${claims.length} CONFIRMED claims → ${claimsPath}`);
  }

  console.error(
    `[all] CONFIRMED ${uniqueLoads(tier("CONFIRMED"))} (${money(sum(tier("CONFIRMED")))}), STRONG ${uniqueLoads(tier("STRONG"))}, PARTIAL ${uniqueLoads(tier("PARTIAL"))}, no-evidence ${noEvidence.length} → ${outPath}`
  );
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
