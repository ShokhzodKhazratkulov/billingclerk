/**
 * READ-ONLY billing audit: email remittance evidence  ×  DB invoice state  ×  bank deposits.
 *
 * Reads the JSON produced by fetch-email-evidence.ts, snapshots Financials/Load/Customer
 * from the database, and (optionally) a normalized bank-deposit JSON, then cross-checks the
 * three sources with the PRODUCTION matcher (matchEvidence) — the same three-signal rule the
 * recon agent books on.
 *
 * Writes NOTHING to the database. Output is a markdown report + a JSON findings file.
 *
 * Usage:
 *   npx tsx --tsconfig scripts/audit/tsconfig.json scripts/audit/reconcile-audit.ts \
 *     --emails=/path/emails.json --out=/path/report.md [--bank=/path/bank.json] [--org=<orgId>]
 */
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import prisma from "@/lib/db";
import { matchEvidence, type EvidenceForMatch, type LoadCandidate } from "@/lib/recon-agent/match";
import { normalizeRef, normalizePayerName } from "@/lib/recon-agent/normalize";
import { loadPayerResolution } from "@/lib/recon-agent/payer-alias-store";
import { withOrg } from "@/lib/with-org";
import { invoiceFaceValueCents } from "@/lib/money";

/** Mirrors the shape fetch-email-evidence.mts writes (declared here so this script has no
 *  runtime dependency on that module — it only ever reads its JSON output). */
interface AuditEmailLine {
  payerLabel: string;
  claimedRef: string;
  normalizedRef: string;
  amountCents: number | null;
  evidenceDate: string | null;
  parsedBy: string;
  origin: "body" | "attachment";
}
interface AuditEmail {
  uid: number;
  messageId: string | null;
  date: string | null;
  from: string;
  domain: string;
  subject: string;
  tier: 1 | 2 | "skip";
  relevanceReason: string;
  attachments: string[];
  zeroYield: boolean;
  visionPending: number;
  lines: AuditEmailLine[];
}

function arg(name: string, fallback?: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  if (fallback !== undefined) return fallback;
  throw new Error(`missing required --${name}=`);
}

/** Candidate load refs carried in a BofA ACH description. Brokers stamp our load number into
 *  the DES:/ID: fields ("MBA Logistics LL DES:51735", "CRESTLINE DES:EPAYMGR ID:CL64801") and
 *  occasionally into the REF*IV addenda. Returns NORMALIZED keys (the matcher's own ref key)
 *  so the caller can hit the same byRef index. Tokens shorter than 4 chars, pure alpha tokens,
 *  and the boilerplate field names are dropped — they generate noise, not matches. */
function bankRefCandidates(description: string): string[] {
  const out = new Set<string>();
  const push = (raw: string | undefined) => {
    if (!raw) return;
    const t = raw.trim();
    if (t.length < 4) return;
    if (/^[A-Za-z]+$/.test(t)) return; // "PAYMENT", "EPAYMGR" — a field label, not a ref
    const key = normalizeRef(t);
    if (key) out.add(key);
  };
  for (const m of description.matchAll(/\bDES:([A-Za-z0-9-]+)/g)) push(m[1]);
  for (const m of description.matchAll(/\bID:([A-Za-z0-9-]+)/g)) push(m[1]);
  for (const m of description.matchAll(/REF\*IV\*([A-Za-z0-9-]+)/g)) push(m[1]);
  return [...out];
}

const money = (c: number | null | undefined) =>
  c === null || c === undefined ? "—" : `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

/** One normalized bank credit (deposit). Produced by parse-bank-statement.ts. */
interface BankDeposit {
  date: string;
  amountCents: number;
  description: string;
  /** Payer name guessed from the description, when derivable. */
  payerLabel?: string | null;
  /** Any reference/trace number carried in the description. */
  ref?: string | null;
}

interface Finding {
  severity: "critical" | "high" | "medium" | "info";
  kind: string;
  loadNumber: string | null;
  customer: string | null;
  invoiceStatus: string | null;
  emailAmount: number | null;
  dbGross: number | null;
  dbPaid: number | null;
  detail: string;
  source: string;
}

async function main() {
  const emailsPath = arg("emails");
  const outPath = arg("out");
  const bankPath = arg("bank", "");
  const orgArg = arg("org", "");

  const emailDoc = JSON.parse(readFileSync(emailsPath, "utf8")) as {
    since: string;
    scanned: number;
    skipped: number;
    errors: number;
    emails: AuditEmail[];
  };

  const orgs = await prisma.organization.findMany({ select: { id: true, name: true } });
  const orgId = orgArg || process.env.GMAIL_ORG_ID || (orgs.length === 1 ? orgs[0].id : "");
  if (!orgId) throw new Error(`multiple orgs — pass --org=<id>. Orgs: ${orgs.map((o) => `${o.id} (${o.name})`).join(", ")}`);
  const orgName = orgs.find((o) => o.id === orgId)?.name ?? orgId;

  // ---- DB snapshot -------------------------------------------------------------------
  const { financials, payerKeys } = await withOrg(
    orgId,
    async (tx) => {
      const rows = await tx.financials.findMany({
        where: { orgId },
        select: {
          id: true,
          grossRate: true,
          invoiceAccessorialCents: true,
          paidAmountCents: true,
          invoiceStatus: true,
          invoiceNumber: true,
          paidDate: true,
          dueDate: true,
          paymentReference: true,
          load: {
            select: {
              loadNumber: true,
              vin: true,
              deliveryDate: true,
              customerId: true,
              customer: { select: { id: true, name: true, quickPayFeePercent: true } },
              // A Manheim/Cox remittance names the VEHICLE (a VIN), not our load number, and a
              // broker's own order id lives on Order.externalOrderId — production's candidate
              // lookup (agent-intake.ts) joins on all four keys. An index built on loadNumber
              // alone reports a real, matchable remittance as "matches no load".
              order: {
                select: {
                  externalOrderId: true,
                  vehicles: { where: { voidedAt: null }, select: { normalizedVin: true } },
                },
              },
            },
          },
        },
      });
      // Below, `grossRate` is the invoice FACE (rate + approved accessorials) — the amount a payer
      // was billed and the basis production matches on (C-67, billing audit 2026-09-10).
      const financials = rows.map((f) => ({ ...f, grossRate: invoiceFaceValueCents(f.grossRate, f.invoiceAccessorialCents) }));
      const { byNameKey } = await loadPayerResolution(tx, orgId);
      return { financials, payerKeys: byNameKey };
    },
    { isolationLevel: "RepeatableRead" }
  );

  const candidates: LoadCandidate[] = financials.map((f) => ({
    financialsId: f.id,
    loadNumber: f.load?.loadNumber ?? null,
    vin: f.load?.vin ?? null,
    customerId: f.load?.customerId ?? null,
    customerName: f.load?.customer?.name ?? "",
    grossRateCents: f.grossRate,
    invoiceStatus: f.invoiceStatus,
    paidDate: f.paidDate ? f.paidDate.toISOString() : null,
    quickPayFeePercent: f.load?.customer?.quickPayFeePercent ?? null,
  }));
  const byFinancialsId = new Map(financials.map((f) => [f.id, f]));

  // ONE lookup index over every key a payer might name, mirroring production's candidate
  // query (agent-intake.ts): our load number (plus the Manheim/Syngin "10"-prefix variant),
  // the load's VIN, the broker's own order id, and every non-void vehicle VIN on the order.
  const byRef = new Map<string, LoadCandidate[]>();
  const addKey = (raw: string | null | undefined, c: LoadCandidate) => {
    const key = normalizeRef(raw);
    if (!key) return;
    const bucket = byRef.get(key) ?? [];
    if (!bucket.some((x) => x.financialsId === c.financialsId)) bucket.push(c);
    byRef.set(key, bucket);
  };
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const f = financials[i];
    addKey(c.loadNumber, c);
    // Manheim/Syngin quote a bare number back with a "10" prefix; production admits both.
    const numeric = normalizeRef(c.loadNumber);
    if (numeric && /^\d+$/.test(numeric)) addKey(`10${numeric}`, c);
    addKey(c.vin, c);
    addKey(f.load?.order?.externalOrderId, c);
    for (const v of f.load?.order?.vehicles ?? []) addKey(v.normalizedVin, c);
  }

  // ---- email evidence × DB -----------------------------------------------------------
  const findings: Finding[] = [];
  const matchedFinancials = new Map<string, { amountCents: number | null; subject: string; date: string | null }>();
  let lineNo = 0;
  const outcomeCounts: Record<string, number> = {};

  for (const email of emailDoc.emails) {
    for (const line of email.lines) {
      lineNo++;
      const customerId = payerKeys.get(normalizePayerName(line.payerLabel)) ?? null;
      const pool = byRef.get(line.normalizedRef) ?? [];

      const evidence: EvidenceForMatch = {
        evidenceId: `audit-${lineNo}`,
        payerLabel: line.payerLabel,
        customerId,
        claimedRef: line.claimedRef,
        normalizedRef: line.normalizedRef,
        amountCents: line.amountCents,
      };
      const result = matchEvidence(evidence, pool);
      outcomeCounts[result.outcome] = (outcomeCounts[result.outcome] ?? 0) + 1;

      const f = result.matchedFinancialsId ? byFinancialsId.get(result.matchedFinancialsId) : undefined;
      if (result.matchedFinancialsId) {
        matchedFinancials.set(result.matchedFinancialsId, {
          amountCents: line.amountCents,
          subject: email.subject,
          date: email.date,
        });
      }
      const src = `email ${email.date?.slice(0, 10) ?? "?"} "${email.subject.slice(0, 70)}" (${line.parsedBy})`;

      if (result.outcome === "exact" && f && f.invoiceStatus !== "Paid") {
        findings.push({
          severity: "critical",
          kind: "PAID_IN_EMAIL_OPEN_IN_DB",
          loadNumber: result.matchedLoadNumber,
          customer: f.load?.customer?.name ?? null,
          invoiceStatus: f.invoiceStatus,
          emailAmount: line.amountCents,
          dbGross: f.grossRate,
          dbPaid: f.paidAmountCents,
          detail: `Remittance names ${money(line.amountCents)} against ref ${line.claimedRef}; invoice still ${f.invoiceStatus}. Cash likely received but never booked.`,
          source: src,
        });
      } else if (result.outcome === "amount-mismatch" && f) {
        const delta = (line.amountCents ?? 0) - f.grossRate;
        findings.push({
          severity: "high",
          kind: delta < 0 ? "SHORT_PAY" : "OVER_PAY",
          loadNumber: result.matchedLoadNumber,
          customer: f.load?.customer?.name ?? null,
          invoiceStatus: f.invoiceStatus,
          emailAmount: line.amountCents,
          dbGross: f.grossRate,
          dbPaid: f.paidAmountCents,
          detail: `Remittance ${money(line.amountCents)} vs gross ${money(f.grossRate)} (delta ${money(delta)}), beyond the payer's fee tolerance.`,
          source: src,
        });
      } else if (result.outcome === "already-paid" && f) {
        const booked = f.paidAmountCents;
        if (booked !== null && line.amountCents !== null && booked !== line.amountCents) {
          findings.push({
            severity: "high",
            kind: "PAID_AMOUNT_DISAGREES",
            loadNumber: result.matchedLoadNumber,
            customer: f.load?.customer?.name ?? null,
            invoiceStatus: f.invoiceStatus,
            emailAmount: line.amountCents,
            dbGross: f.grossRate,
            dbPaid: booked,
            detail: `Invoice booked Paid at ${money(booked)} but the remittance names ${money(line.amountCents)}.`,
            source: src,
          });
        }
      } else if (result.outcome === "unmatched") {
        findings.push({
          severity: "medium",
          kind: "REMITTANCE_MATCHES_NO_LOAD",
          loadNumber: null,
          customer: null,
          invoiceStatus: null,
          emailAmount: line.amountCents,
          dbGross: null,
          dbPaid: null,
          detail: `Payer "${line.payerLabel}" paid ${money(line.amountCents)} against ref ${line.claimedRef} — no load carries that number. Missing load, or a ref we never recorded.`,
          source: src,
        });
      } else if (result.outcome === "ambiguous") {
        findings.push({
          severity: "medium",
          kind: "AMBIGUOUS_EVIDENCE",
          loadNumber: null,
          customer: null,
          invoiceStatus: null,
          emailAmount: line.amountCents,
          dbGross: null,
          dbPaid: null,
          detail: `${result.reason} (payer "${line.payerLabel}", ref ${line.claimedRef}).`,
          source: src,
        });
      }
    }
  }

  // ---- DB-side scope: the UNPAID book -------------------------------------------------
  // The audit question is "which invoices we still consider OPEN have in fact been paid",
  // so the report centres on non-Paid rows. Paid rows stay in the matcher's candidate pool
  // (a remittance for a paid load must resolve as already-paid, not be mis-reported as
  // matching nothing), but they generate no findings of their own.
  let unmeasuredPaid = 0;
  for (const f of financials) if (f.invoiceStatus === "Paid" && f.paidAmountCents === null) unmeasuredPaid++;
  const unpaid = financials.filter((f) => f.invoiceStatus !== "Paid");

  // ---- bank leg ----------------------------------------------------------------------
  // The statement is a WINDOW, not the whole history: every bank-side verdict is asserted
  // ONLY inside [first credit, last credit]. An unpaid invoice or a remittance outside that
  // window is NOT evidence of anything — the statement simply cannot speak to it, and
  // saying otherwise would manufacture a finding out of missing data.
  let bank: BankDeposit[] = [];
  const bankNotes: string[] = [];
  if (bankPath) {
    bank = JSON.parse(readFileSync(bankPath, "utf8")) as BankDeposit[];
    if (bank.length === 0) throw new Error("bank file parsed to zero credits");
    const dates = bank.map((d) => new Date(d.date).getTime()).sort((a, b) => a - b);
    const bankFrom = dates[0];
    const bankTo = dates[dates.length - 1];
    const inBankWindow = (t: number) => t >= bankFrom && t <= bankTo;
    /** Invoices a credit has already been tied to, so the weak amount path cannot re-claim
     *  an invoice the strong ref path already spoke for. */
    const bankAttributedFinancials = new Set<string>();
    const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

    // A1. REF-ATTRIBUTED CREDITS — the strong path. Brokers stamp OUR load number into the
    // ACH addenda ("MBA Logistics LL DES:51735", "CRESTLINE DES:EPAYMGR ID:CL64801"), so a
    // credit can be tied to a specific load by the SAME normalized-ref key the matcher uses.
    // A ref hit is evidence about ONE invoice; an amount hit alone is not (a broker pays a
    // dozen $400 loads a month), which is why the two paths carry different severities.
    const depositUsed = new Set<number>();
    for (let j = 0; j < bank.length; j++) {
      const d = bank[j];
      const refCands = bankRefCandidates(d.description)
        .flatMap((r) => byRef.get(r) ?? [])
        .filter((c, i, arr) => arr.findIndex((x) => x.financialsId === c.financialsId) === i);
      if (refCands.length !== 1) continue; // 0 = no ref hit; >1 = the id-reuse trap, never auto-pin
      const c = refCands[0];
      const f = byFinancialsId.get(c.financialsId);
      if (!f) continue;
      depositUsed.add(j);
      bankAttributedFinancials.add(c.financialsId);
      if (f.invoiceStatus === "Paid") continue; // correctly booked — nothing to report
      const exact = d.amountCents === f.grossRate;
      findings.push({
        severity: exact ? "critical" : "high",
        kind: exact ? "UNPAID_BUT_BANK_CREDIT_MATCHES" : "UNPAID_BUT_PARTIAL_CREDIT_LANDED",
        loadNumber: f.load?.loadNumber ?? null,
        customer: f.load?.customer?.name ?? null,
        invoiceStatus: f.invoiceStatus,
        emailAmount: null,
        dbGross: f.grossRate,
        dbPaid: d.amountCents,
        detail: exact
          ? `Invoice is ${f.invoiceStatus}, but a credit of exactly ${money(d.amountCents)} naming this load landed ${d.date}. Cash received, invoice never closed.`
          : `Invoice is ${f.invoiceStatus}; a credit naming this load landed ${d.date} for ${money(d.amountCents)} against a ${money(f.grossRate)} gross (delta ${money(d.amountCents - f.grossRate)}).`,
        source: `bank ${d.date} "${d.description.slice(0, 70)}"`,
      });
    }

    // A2. AMOUNT+PAYER CREDITS — the weak path, deliberately reported as a LEAD, not a fact.
    // When one payer has several open invoices at the same gross the credit cannot be pinned
    // to one of them, so the finding names the whole candidate set instead of guessing.
    for (let j = 0; j < bank.length; j++) {
      if (depositUsed.has(j)) continue;
      const d = bank[j];
      const depKey = normalizePayerName(d.payerLabel ?? "");
      if (!depKey) continue;
      const cands = unpaid.filter((f) => {
        if (f.grossRate !== d.amountCents) return false;
        if (bankAttributedFinancials.has(f.id)) return false;
        const payerKey = normalizePayerName(f.load?.customer?.name ?? "");
        return payerKey.length > 0 && (depKey.includes(payerKey) || payerKey.includes(depKey));
      });
      if (cands.length === 0) continue;
      depositUsed.add(j);
      const single = cands.length === 1 ? cands[0] : null;
      if (single) bankAttributedFinancials.add(single.id);
      findings.push({
        severity: "high",
        kind: single ? "UNPAID_LIKELY_PAID_BY_AMOUNT" : "UNPAID_CREDIT_AMBIGUOUS",
        loadNumber: single?.load?.loadNumber ?? null,
        customer: single?.load?.customer?.name ?? d.payerLabel ?? null,
        invoiceStatus: single?.invoiceStatus ?? null,
        emailAmount: null,
        dbGross: single?.grossRate ?? null,
        dbPaid: d.amountCents,
        detail: single
          ? `Credit ${money(d.amountCents)} from "${d.payerLabel}" on ${d.date} equals this open invoice's gross and the payer matches, but the ACH carries no load ref — a strong lead, confirm before booking.`
          : `Credit ${money(d.amountCents)} from "${d.payerLabel}" on ${d.date} matches ${cands.length} open invoices at the same gross (${cands.map((c) => c.load?.loadNumber ?? "?").join(", ")}) — cannot be pinned to one.`,
        source: `bank "${d.description.slice(0, 80)}"`,
      });
    }

    // B. A REMITTANCE THAT NEVER LANDED — only assertable when the claimed payment date sits
    // inside the statement window with room for the ACH to settle (21 days), else the credit
    // could simply live in a month we were not given.
    const claims: { amountCents: number; date: string | null; payer: string; ref: string }[] = [];
    for (const e of emailDoc.emails)
      for (const l of e.lines)
        if (l.amountCents !== null)
          claims.push({ amountCents: l.amountCents, date: e.date, payer: l.payerLabel, ref: l.claimedRef });

    const claimUsed = new Set<number>();
    let tied = 0;
    for (let i = 0; i < claims.length; i++) {
      const c = claims[i];
      const hit = bank.findIndex(
        (d, j) =>
          !depositUsed.has(j) &&
          d.amountCents === c.amountCents &&
          (!c.date || Math.abs(new Date(d.date).getTime() - new Date(c.date).getTime()) / 86_400_000 <= 21)
      );
      if (hit >= 0) {
        depositUsed.add(hit);
        claimUsed.add(i);
        tied++;
        continue;
      }
      const claimTime = c.date ? new Date(c.date).getTime() : NaN;
      const assertable = !Number.isNaN(claimTime) && inBankWindow(claimTime) && claimTime <= bankTo - 21 * 86_400_000;
      if (!assertable) continue; // outside what this statement can prove — stay silent
      findings.push({
        severity: "high",
        kind: "REMITTANCE_NEVER_HIT_BANK",
        loadNumber: null,
        customer: c.payer,
        invoiceStatus: null,
        emailAmount: c.amountCents,
        dbGross: null,
        dbPaid: null,
        detail: `Payer "${c.payer}" claimed ${money(c.amountCents)} (ref ${c.ref}) on ${c.date?.slice(0, 10)}, but no credit of that amount landed within 21 days — inside the statement window, so the absence is real.`,
        source: "email",
      });
    }

    // C. CASH WE CANNOT ATTRIBUTE — a credit tied to no remittance and to no invoice gross.
    const grossSet = new Set(financials.map((f) => f.grossRate));
    for (let j = 0; j < bank.length; j++) {
      if (depositUsed.has(j)) continue;
      const d = bank[j];
      findings.push({
        severity: grossSet.has(d.amountCents) ? "high" : "medium",
        kind: "UNATTRIBUTED_BANK_CREDIT",
        loadNumber: null,
        customer: d.payerLabel ?? null,
        invoiceStatus: null,
        emailAmount: null,
        dbGross: null,
        dbPaid: d.amountCents,
        detail: grossSet.has(d.amountCents)
          ? `Credit ${money(d.amountCents)} on ${d.date} matches some invoice's gross exactly but no remittance or payer-matched invoice claimed it — likely a payment booked to nothing.`
          : `Credit ${money(d.amountCents)} on ${d.date} matches no remittance line and no invoice gross.`,
        source: `bank "${d.description.slice(0, 80)}"`,
      });
    }

    bankNotes.push(
      `Bank window **${iso(bankFrom)} → ${iso(bankTo)}**: ${bank.length} credits totalling ${money(bank.reduce((n, d) => n + d.amountCents, 0))}. ${tied} tied to a remittance line, ${bank.length - depositUsed.size} unattributed. Bank-side verdicts are asserted only inside this window.`
    );
  }

  // ---- report ------------------------------------------------------------------------
  const order = { critical: 0, high: 1, medium: 2, info: 3 } as const;
  findings.sort((a, b) => order[a.severity] - order[b.severity] || a.kind.localeCompare(b.kind));

  const zeroYield = emailDoc.emails.filter((e) => e.zeroYield);
  const visionPending = emailDoc.emails.filter((e) => e.visionPending > 0 && e.zeroYield);
  const totalLines = emailDoc.emails.reduce((n, e) => n + e.lines.length, 0);
  const bySeverity = (s: Finding["severity"]) => findings.filter((f) => f.severity === s);

  const lines: string[] = [];
  lines.push(`# Billing audit — email × database${bankPath ? " × bank" : ""}`);
  lines.push("");
  lines.push(`Org: **${orgName}** (\`${orgId}\`)  `);
  lines.push(`Window: **${emailDoc.since.slice(0, 10)} → today**  `);
  lines.push(`Mail scanned: **${emailDoc.scanned}** (${emailDoc.skipped} skipped as noise, ${emailDoc.errors} parse errors)  `);
  lines.push(`Collected emails: **${emailDoc.emails.length}**, remittance lines extracted: **${totalLines}**  `);
  lines.push(`Invoices in DB: **${financials.length}**, of which **${unpaid.length} unpaid** (${money(unpaid.reduce((n, f) => n + f.grossRate, 0))} gross — the audited book)`);
  const byStatus = new Map<string, { n: number; cents: number }>();
  for (const f of unpaid) {
    const cur = byStatus.get(f.invoiceStatus) ?? { n: 0, cents: 0 };
    byStatus.set(f.invoiceStatus, { n: cur.n + 1, cents: cur.cents + f.grossRate });
  }
  lines.push("");
  lines.push(
    `Unpaid book: ${[...byStatus.entries()].map(([s, v]) => `**${s}** ${v.n} (${money(v.cents)})`).join(", ")}`
  );
  lines.push("");
  lines.push(`## Findings — ${bySeverity("critical").length} critical, ${bySeverity("high").length} high, ${bySeverity("medium").length} medium, ${bySeverity("info").length} info`);
  lines.push("");
  lines.push(`Matcher outcomes: ${Object.entries(outcomeCounts).map(([k, v]) => `${k}=${v}`).join(", ") || "none"}`);
  lines.push("");
  lines.push(`Paid invoices with an unmeasured received amount (\`paidAmountCents\` NULL — the legacy baseline, counted not listed): **${unmeasuredPaid}**`);
  if (bankNotes.length) lines.push("", bankNotes.join(" "));
  lines.push("");

  for (const sev of ["critical", "high", "medium", "info"] as const) {
    const group = bySeverity(sev);
    if (group.length === 0) continue;
    lines.push(`### ${sev.toUpperCase()} (${group.length})`);
    lines.push("");
    lines.push("| Kind | Load | Customer | Status | Email $ | DB gross | DB paid | Detail |");
    lines.push("|---|---|---|---|---|---|---|---|");
    const CAP = 250;
    for (const f of group.slice(0, CAP)) {
      lines.push(
        `| ${f.kind} | ${f.loadNumber ?? "—"} | ${(f.customer ?? "—").replace(/\|/g, "/")} | ${f.invoiceStatus ?? "—"} | ${money(f.emailAmount)} | ${money(f.dbGross)} | ${money(f.dbPaid)} | ${f.detail.replace(/\|/g, "/")} <br><sub>${f.source.replace(/\|/g, "/")}</sub> |`
      );
    }
    if (group.length > CAP)
      lines.push(`\n_${group.length - CAP} further ${sev} findings of this severity are in the JSON companion file (table truncated at ${CAP})._`);
    lines.push("");
  }

  if (zeroYield.length) {
    lines.push(`### Collected but unparsed (${zeroYield.length})`);
    lines.push("");
    lines.push(`These emails passed the relevance gate but no deterministic adapter extracted a line — the production path would send them to a human (or to OCR/vision, which this read-only audit does not run: ${visionPending.length} have image/scanned attachments).`);
    lines.push("");
    lines.push("| Date | From | Subject | Attachments |");
    lines.push("|---|---|---|---|");
    for (const e of zeroYield.slice(0, 100)) {
      lines.push(
        `| ${e.date?.slice(0, 10) ?? "—"} | ${e.domain || "—"} | ${e.subject.replace(/\|/g, "/").slice(0, 90)} | ${e.attachments.join(", ").replace(/\|/g, "/").slice(0, 60) || "—"} |`
      );
    }
    if (zeroYield.length > 100) lines.push(`| … | | ${zeroYield.length - 100} more | |`);
    lines.push("");
  }

  writeFileSync(outPath, lines.join("\n"));
  writeFileSync(outPath.replace(/\.md$/, ".json"), JSON.stringify({ orgId, findings, outcomeCounts }, null, 2));
  console.error(`[audit] ${findings.length} findings → ${outPath}`);
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
