/**
 * Book the audit's CONFIRMED-PAID invoices (2026-08-03), via the app's own money write.
 *
 * Uses markPaidTx — the shared "book a payment" helper — inside a withOrg RLS-scoped tx, so
 * every contract the web PUT enforces applies here too: a measured amount is required, a COD
 * billed-unpaid row is refused, paidDate stamps append-once, paymentReference fills only when
 * empty, and the driver split is never touched. An AuditLog row is written in the SAME tx, so
 * a booking and its audit evidence are one atomic unit.
 *
 * TWO CONFIRMATION PATHS, each labelled with its own `reason` in the decision row and the
 * AuditLog it writes — never conflated:
 *
 *   1. DOUBLE-CONFIRMATION (the only path for --syngin / --cox rows, and the default for
 *      --claims rows too): a load books only when it appears in BOTH independent sources —
 *      the PRODUCTION matcher's `exact` set (three signals: ref + payer + amount), replayed
 *      over the swept mailbox, AND the payer's own remittance document, parsed and cross-footed
 *      against its printed total. reason: "confirmed by BOTH the matcher and the payer's
 *      document, amount equals the invoice face".
 *
 *   2. DOCUMENT-ONLY (--claims file entries ONLY, and only when the matcher genuinely did not
 *      reach 'exact' for that load): a deliberate single-source path for a payer whose matcher
 *      verdict is STRUCTURALLY blocked by OUR OWN data — one broker carried under several
 *      Customer records, so the payer signal can never confirm no matter how good the evidence.
 *      collect-document-claims.mts has already required a UNIQUE ref hit and an amount EQUAL to
 *      gross before a claim is ever written; that equality is re-checked below against the live
 *      row, and the claims FILE itself is validated (see "claims-file validation" below) before
 *      any entry is trusted. reason: "payer document only (matcher structurally blocked: payer
 *      split across multiple Customer records), amount equals the invoice face".
 *
 * The document-only exemption is carried ON THE CLAIM ITSELF (`source: "claims-file"`, stamped
 * only by validateClaimsFile), NOT as a global flag and NOT as a side-set that can drift from
 * the `claims` Map. A --syngin/--cox row merged over the same loadNumber replaces the claim —
 * and its `source` with it — so it still requires the matcher's 'exact' verdict to book, even in
 * a mixed invocation that also passes --claims. Two fixed defects live in that sentence:
 *   - an earlier version tested a global `!claimsPath` flag, which silently dropped the
 *     matcher-confirmation requirement for EVERY entry — including syngin/cox entries that had
 *     nothing to do with the claims file — the moment any --claims file was supplied at all.
 *     Proof it fired: docs/billing-audit-booking-result-pal-acv-2026-08-03.json, 14/14 booked
 *     rows with matcherAmountCents: null, all mislabelled "confirmed by BOTH".
 *   - its replacement was a `claimsFileRefs` Set that the syngin/cox merges never deleted from,
 *     so a loadNumber whose claims-file entry got OVERWRITTEN by a voucher row kept the
 *     exemption, booked with no matcher confirmation, and was stamped with the false reason
 *     "payer split across multiple Customer records" — which is not what a VENDPYMT voucher is.
 *     A discriminator on the claim cannot drift from the claim; a parallel Set can.
 *
 * CLAIMS-FILE VALIDATION (document-only path): every --claims entry's keys must match the
 * DocumentClaim contract (collect-document-claims.mts) — an undeclared key (e.g. a hand-typed
 * "note") fails the whole file loudly rather than being silently ignored, naming the offending
 * loadNumber and key. Every entry must carry `evidence` with a non-empty `sourceRow`: the
 * producer's own DocumentClaim declares `evidence` REQUIRED, so a claim missing it did not come
 * from the producer, and booking it would be a single-source money write with NO provenance at
 * all (and a verifiedAgainst audit blob that spreads nothing). Claims are then cross-footed PER
 * SOURCE ROW, not per operator-chosen `splitOf` label: every claim citing the same
 * (whitespace-normalized) printed row is bucketed under that row's text, and the bucket must
 * consume the row's printed total EXACTLY ONCE — using src/lib/money.ts for the cents arithmetic
 * — before ANY of its members may book. That is what stops one $1,050.00 printed row from
 * validating $2,100.00 of bookings via a full-amount claim PLUS a split group, or via two
 * different `splitOf` labels over the same row. `splitOf` survives only as the operator's
 * explicit assertion that a PARTIAL amount is deliberate (a partial claim lacking it is still
 * rejected). Standing prevention for DEFECT_LOG C-16: a document with a printed TOTAL must
 * cross-foot, so a whole-table mis-map (or a hand-typed split that doesn't add up) never auto-books.
 *
 * Anything present in only one source with no valid claim, or whose amounts disagree between
 * sources, is REPORTED AND SKIPPED, never booked.
 *
 * The amount booked is the amount the PAYER'S DOCUMENT states, and it must equal the invoice
 * FACE (haul rate + approved accessorials, money.ts) — a row where they differ is skipped for a
 * human (a short/over-pay is not a clean book).
 *
 * IDEMPOTENT: a row already Paid is skipped. Safe to re-run. The decisions come from a snapshot
 * taken before the loop, so each booking passes `onlyIfUnpaid`: the envelope re-reads the LOCKED
 * live row and REFUSES an invoice that went Paid or picked up a receipt meanwhile, and a requestId
 * replay that posted nothing — reported as "refused", never as "booked".
 *
 * Usage:
 *   node .audit-build/book-payments.mjs --emails=… [--claims=…] [--syngin=… --cox=…] [--execute --audit-id=YYYY-MM-DD]
 * Without --execute it is a DRY RUN: it reads, decides, prints, and writes nothing.
 */
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import prisma from "@/lib/db";
import { withOrg } from "@/lib/with-org";
import { MarkPaidError } from "@/lib/financials/mark-paid";
import { systemActor } from "@/lib/audit";
import { bookConfirmedPaymentTx, ConfirmedPaymentRefused } from "@/lib/payments/book-confirmed-payment";
import { matchEvidence, type EvidenceForMatch, type LoadCandidate } from "@/lib/recon-agent/match";
import { normalizeRef, normalizePayerName } from "@/lib/recon-agent/normalize";
import { loadPayerResolution } from "@/lib/recon-agent/payer-alias-store";
// The single source of settlement/money-arithmetic truth (AGENTS.md) — used to parse the
// money printed on a claim's own sourceRow (toCentsStrict: throws on garbage rather than
// silently reading a $0) and, when a splitOf cross-foot fails, to show what an even split
// of the source row's total would look like (splitCents) so a human can see the discrepancy.
import { toCentsStrict, splitCents, invoiceFaceValueCents } from "@/lib/money";

function arg(name: string, fallback?: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  if (fallback !== undefined) return fallback;
  throw new Error(`missing required --${name}=`);
}
const EXECUTE = process.argv.includes("--execute");
const money = (c: number | null) => (c === null ? "—" : `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`);

interface SweptEmail {
  date: string | null;
  subject: string;
  lines: { payerLabel: string; claimedRef: string; normalizedRef: string; amountCents: number | null; parsedBy: string }[];
}

/** A load the documents say was paid, with the document that says so. Mirrors (a superset,
 *  matching what collect-document-claims.mts's DocumentClaim actually writes) the contract
 *  validateClaimsFile() enforces against a --claims file below — `proof` is that script's
 *  free-text summary line, `splitOf` is the ONLY sanctioned way to explain an amount that
 *  doesn't match its own cited sourceRow (see validateClaimsFile). Any key not listed here
 *  (or on `evidence`) is a hand-edit and is rejected, not silently accepted. */
interface DocClaim {
  loadNumber: string;
  amountCents: number;
  reference: string;
  paidDate: string | null;
  /** WHICH SOURCE produced this claim, stamped by the code that built it — never read from the
   *  file (`source` is not a declared claims-file key, so an entry that tries to assert its own
   *  provenance is rejected as an undeclared key). Only "claims-file" — a record that survived
   *  validateClaimsFile — may book on the document-only path; the voucher sources still need the
   *  matcher. Carrying this on the claim is what keeps the exemption from drifting when a
   *  --syngin/--cox row overwrites the same loadNumber in the `claims` Map. */
  source: "claims-file" | "syngin" | "cox";
  proof?: string;
  /** Names the shared source document/group for a claim whose amountCents is a PART of, not
   *  equal to, the total printed on evidence.sourceRow (e.g. one combined invoice covering
   *  several loads). Every claim carrying the same splitOf value must sum EXACTLY to that
   *  row's printed total (validateClaimsFile) before any of them may book. */
  splitOf?: string;
  /** Where a human can go to re-verify this WITHOUT trusting the script: the source message,
   *  its Message-ID, the attachment that carried the table, and the verbatim row. Persisted
   *  into the AuditLog so the provenance outlives this run. Optional ONLY because the
   *  --syngin/--cox voucher rows below share this shape and carry their proof in the voucher
   *  reference instead; validateClaimsFile REQUIRES it (with a non-empty sourceRow) on every
   *  claims-file entry, because those are the only claims allowed to book single-source. */
  evidence?: {
    messageId?: string | null;
    from?: string;
    subject?: string;
    sentAt?: string | null;
    attachment?: string | null;
    sourceRow?: string | null;
    parsedBy?: string;
  };
}

/** Keys the claims-file contract declares — the union of what collect-document-claims.mts's
 *  DocumentClaim actually writes (loadNumber/amountCents/reference/paidDate/proof/evidence)
 *  plus `splitOf`, the one field this script adds for a declared, cross-footed split. Anything
 *  else on a --claims entry is a hand-edit that bypassed the producer script (the historical
 *  defect: a hand-typed `evidence.note` on loads 699328/699329 instead of a validated split). */
const CLAIM_KEYS = new Set(["loadNumber", "amountCents", "reference", "paidDate", "proof", "evidence", "splitOf"]);
const EVIDENCE_KEYS = new Set(["messageId", "from", "subject", "sentAt", "attachment", "sourceRow", "parsedBy"]);

/** Pull the LAST money-shaped token off a printed row ("Invoice 699336 April 10, 2026
 *  1,050.00 0.00 1,050.00" -> $1,050.00). Every adapter that populates sourceRow prints the
 *  row's own running total last (amount / fee / TOTAL, in that column order) — this is the one
 *  number the source row itself vouches for, and the thing a splitOf claim must cross-foot
 *  against. Throws (never `|| 0`) when the row has no parseable money token — a claim citing a
 *  sourceRow that doesn't actually contain a total is not evidence, it's a typo. */
function parseRowTotalCents(sourceRow: string): number {
  const matches = sourceRow.match(/\d[\d,]*\.\d{2}/g);
  if (!matches || matches.length === 0) {
    throw new Error(`claims file: sourceRow has no money amount to cross-foot against: ${JSON.stringify(sourceRow)}`);
  }
  return toCentsStrict(matches[matches.length - 1]);
}

/** One printed row is ONE payment, so the cross-foot has to be keyed on the row itself. Collapse
 *  runs of whitespace and trim, so a re-typed "699336  1,050.00" and "699336 1,050.00" are the
 *  same row rather than two independent buckets each entitled to the full total. Two genuinely
 *  different documents that happen to print byte-identical rows will collide here and fail the
 *  sum — deliberately the conservative direction: a human resolves it, nothing auto-books twice. */
const normalizeRowText = (row: string) => row.replace(/\s+/g, " ").trim();

/**
 * Validate a raw --claims file BEFORE any entry is trusted. Three independent guards, all
 * failing LOUDLY (this is the file that grants the single-source booking exemption — a silent
 * pass-through here is exactly how loads 699328/699329 got a hand-typed, unchecked $525/$525
 * split into production; see docs/billing-audit-booking-result-pal-acv-2026-08-03.json):
 *
 *   1. No entry (or its evidence sub-object) may carry a key this contract doesn't declare.
 *   2. Every entry must carry evidence with a non-empty sourceRow — the producer declares
 *      `evidence` REQUIRED, so an entry without it is hand-authored, and a claim with no cited
 *      row is a booking with no provenance and nothing to cross-foot against.
 *   3. Every claim citing a given printed row is bucketed under that row's normalized TEXT, and
 *      the bucket must consume the row's printed total EXACTLY ONCE (DEFECT_LOG C-16). Keying on
 *      the row rather than on the `splitOf` label is what closes the two ways one row used to pay
 *      twice: a full-amount claim (which never joined a split group) sitting alongside a split
 *      group on the same row, and two different `splitOf` labels each summing to the same row's
 *      total. A partial amount must still declare `splitOf` — that is now purely the operator
 *      asserting "this partial is deliberate", not the unit the money is conserved over.
 */
function validateClaimsFile(raw: unknown[]): DocClaim[] {
  const out: DocClaim[] = [];
  const rowBuckets = new Map<string, { rowTotalCents: number; printed: string; members: DocClaim[] }>();

  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) {
      throw new Error(`claims file: entry is not an object: ${JSON.stringify(entry)}`);
    }
    const obj = entry as Record<string, unknown>;
    const ln = typeof obj.loadNumber === "string" ? obj.loadNumber : "(missing loadNumber)";

    const extraKeys = Object.keys(obj).filter((k) => !CLAIM_KEYS.has(k));
    if (extraKeys.length > 0) {
      throw new Error(
        `claims file: loadNumber ${ln} carries undeclared key(s) [${extraKeys.join(", ")}] — ` +
        `the DocumentClaim contract does not have these; use a declared field (e.g. "splitOf") instead of hand-typing a new one`
      );
    }
    if (typeof obj.loadNumber !== "string" || obj.loadNumber === "") {
      throw new Error(`claims file: entry missing a string loadNumber: ${JSON.stringify(obj)}`);
    }
    if (!Number.isInteger(obj.amountCents)) {
      throw new Error(`claims file: loadNumber ${ln} amountCents is not an integer cents value: ${JSON.stringify(obj.amountCents)}`);
    }
    if (obj.splitOf !== undefined && typeof obj.splitOf !== "string") {
      throw new Error(`claims file: loadNumber ${ln} splitOf must be a string when present: ${JSON.stringify(obj.splitOf)}`);
    }

    // PROVENANCE IS MANDATORY, not optional. collect-document-claims.mts declares `evidence` a
    // REQUIRED field of DocumentClaim, so demanding it here rejects nothing the producer script
    // can emit — it rejects only hand-authored entries. An entry carrying just the four base
    // keys used to fall straight through every guard below (no sourceRow ⇒ no cross-foot), ride
    // the document-only exemption, book at gross, and write a verifiedAgainst audit blob that
    // spread an absent evidence object: a single-source money write with zero provenance, which
    // is precisely what this validator exists to forbid.
    const evidenceRaw = obj.evidence;
    if (typeof evidenceRaw !== "object" || evidenceRaw === null || Array.isArray(evidenceRaw)) {
      throw new Error(
        `claims file: loadNumber ${ln} has no evidence object — the DocumentClaim contract requires one ` +
        `(messageId/from/subject/sentAt/attachment/sourceRow/parsedBy) so a human can re-verify this ` +
        `payment without trusting the script; got: ${JSON.stringify(evidenceRaw)}`
      );
    }
    const evExtra = Object.keys(evidenceRaw as Record<string, unknown>).filter((k) => !EVIDENCE_KEYS.has(k));
    if (evExtra.length > 0) {
      throw new Error(
        `claims file: loadNumber ${ln} evidence carries undeclared key(s) [${evExtra.join(", ")}] — ` +
        `e.g. a hand-typed "note" belongs in a declared "splitOf" claim instead`
      );
    }
    const sourceRow = (evidenceRaw as Record<string, unknown>).sourceRow;
    if (typeof sourceRow !== "string" || sourceRow.trim() === "") {
      throw new Error(
        `claims file: loadNumber ${ln} evidence has no sourceRow — the verbatim printed row is the only ` +
        `thing the payer's document itself vouches for, and the only thing this claim can be cross-footed ` +
        `against; without it there is nothing to book single-source on: ${JSON.stringify(sourceRow)}`
      );
    }

    // `source` is stamped here, never read from the file (it is not a declared key, so a file
    // asserting its own provenance fails the undeclared-key guard above). Only claims that came
    // through THIS function may take the document-only path in the decision loop.
    const claim: DocClaim = { ...(obj as unknown as Omit<DocClaim, "source">), source: "claims-file" };

    const rowTotalCents = parseRowTotalCents(sourceRow);
    if (rowTotalCents !== claim.amountCents && !claim.splitOf) {
      throw new Error(
        `claims file: loadNumber ${ln} claims $${(claim.amountCents / 100).toFixed(2)} but its own cited ` +
        `sourceRow totals $${(rowTotalCents / 100).toFixed(2)} — undeclared mismatch. Either fix the amount, ` +
        `or add a "splitOf" key asserting the partial is deliberate; every claim citing this row must then sum ` +
        `EXACTLY to $${(rowTotalCents / 100).toFixed(2)}.`
      );
    }
    // Bucket EVERY claim citing this row — full-amount and split alike. A full-amount claim used
    // to be exempted from any ledger, which is how the same printed row could be spent twice:
    // once by the invisible full claim and again by a split group whose own label happened to
    // add up. The row's money is conserved per ROW, so the row is the key.
    const rowKey = normalizeRowText(sourceRow);
    const bucket = rowBuckets.get(rowKey) ?? { rowTotalCents, printed: normalizeRowText(sourceRow), members: [] };
    bucket.members.push(claim);
    rowBuckets.set(rowKey, bucket);

    out.push(claim);
  }

  for (const bucket of rowBuckets.values()) {
    const sumCents = bucket.members.reduce((s, m) => s + m.amountCents, 0);
    if (sumCents === bucket.rowTotalCents) continue; // the row is consumed exactly once
    const evenSplit = splitCents(bucket.rowTotalCents, bucket.members.length)
      .map((c) => `$${(c / 100).toFixed(2)}`)
      .join(" + ");
    throw new Error(
      `claims file: the claim(s) citing source row ${JSON.stringify(bucket.printed)} ` +
      `(loadNumber ${bucket.members.map((m) => m.loadNumber).join(", ")}) sum to $${(sumCents / 100).toFixed(2)} ` +
      `but that row itself totals $${(bucket.rowTotalCents / 100).toFixed(2)} — one printed row may be consumed ` +
      `EXACTLY ONCE, so ${sumCents > bucket.rowTotalCents ? "this row is being paid out more than the payer printed" : "part of this row is unaccounted for"} ` +
      `(an even split across ${bucket.members.length} would be ${evenSplit}). ` +
      `Fix before any claim citing this row may book (DEFECT_LOG C-16).`
    );
  }

  return out;
}

/** Merge a --syngin/--cox voucher row into the claims Map. The Map is keyed by loadNumber, so a
 *  voucher row CAN land on a loadNumber the --claims file already validated — and when it does it
 *  replaces the file's evidence blob with a voucher that carries none. Say so on stderr rather
 *  than losing the provenance silently, and let the replaced `source` do the rest: the decision
 *  loop reads it, so the row drops back to the double-confirmation path and can no longer be
 *  stamped "payer split across multiple Customer records" — a false description of a VENDPYMT
 *  voucher, and exactly what the old parallel-Set version printed for it. */
function mergeVoucherClaim(claims: Map<string, DocClaim>, claim: DocClaim) {
  if (claims.get(claim.loadNumber)?.source === "claims-file") {
    console.error(
      `  WARN ${claim.loadNumber}: --${claim.source} row replaces a validated --claims entry; its evidence blob ` +
      `is discarded and this load now requires the matcher's 'exact' verdict to book`
    );
  }
  claims.set(claim.loadNumber, claim);
}

interface Decision {
  loadNumber: string;
  customer: string;
  financialsId: string;
  status: string;
  grossCents: number;
  docAmountCents: number | null;
  matcherAmountCents: number | null;
  reference: string | null;
  paidDate: string | null;
  evidence?: DocClaim["evidence"];
  action: "book" | "skip";
  reason: string;
}

async function main() {
  const emailsPath = arg("emails");
  const synginPath = arg("syngin", "");
  const coxPath = arg("cox", "");
  const claimsPath = arg("claims", "");
  const outPath = arg("out", "");

  // ── source 2: the payers' own documents ────────────────────────────────────────────
  const claims = new Map<string, DocClaim>();
  if (claimsPath) {
    // DOCUMENT-CLAIM mode (audit 2026-08-03). For a payer whose matcher verdict is blocked by
    // OUR OWN data — one broker carried under several Customer records, so the payer signal
    // can never confirm however good the evidence is — the payer's itemised remittance IS the
    // confirmation. collect-document-claims.mts has already required a UNIQUE ref hit and an
    // amount EQUAL to gross; the same equality is re-checked below against the live row.
    // validateClaimsFile rejects hand-edited entries (undeclared keys, unexplained/unproven
    // splits) before any of them can reach that point — see its docstring for why.
    // Each validated record carries source "claims-file"; that stamp — not a parallel Set — is
    // what the decision loop tests before granting the document-only exemption, so an overwrite
    // below can never leave the exemption behind on a claim that no longer deserves it.
    const rawClaims = JSON.parse(readFileSync(claimsPath, "utf8")) as unknown[];
    for (const c of validateClaimsFile(rawClaims)) claims.set(c.loadNumber, c);
  }
  const syngin = synginPath ? (JSON.parse(readFileSync(synginPath, "utf8")) as {
    openButPaid: { row: { voucher: string; paymentDate: string | null }; f: { load: { loadNumber: string | null } | null }; totalPaid: number }[];
  }) : { openButPaid: [] as never[] };
  for (const x of syngin.openButPaid) {
    const ln = x.f.load?.loadNumber;
    if (!ln) continue;
    mergeVoucherClaim(claims, {
      loadNumber: ln,
      amountCents: x.totalPaid,
      reference: `VENDPYMT${x.row.voucher}`,
      paidDate: x.row.paymentDate,
      source: "syngin",
    });
  }
  const cox = coxPath ? (JSON.parse(readFileSync(coxPath, "utf8")) as {
    openButPaid: { row: { invoiceNumber: string; paymentRef: string | null; paymentDate: string | null; amountCents: number }; f: { load: { loadNumber: string | null } | null } }[];
  }) : { openButPaid: [] as never[] };
  for (const x of cox.openButPaid) {
    const ln = x.f.load?.loadNumber;
    if (!ln) continue;
    mergeVoucherClaim(claims, {
      loadNumber: ln,
      amountCents: x.row.amountCents,
      reference: x.row.paymentRef ? `COX-${x.row.paymentRef}` : `COX-${x.row.invoiceNumber}`,
      paidDate: x.row.paymentDate,
      source: "cox",
    });
  }

  // ── source 1: replay the PRODUCTION matcher over the swept mailbox ──────────────────
  const orgs = await prisma.organization.findMany({ select: { id: true, name: true } });
  const orgId = process.env.GMAIL_ORG_ID || (orgs.length === 1 ? orgs[0].id : "");
  if (!orgId) throw new Error("cannot resolve orgId");

  // Financials and payer aliases are tenant tables under FORCE RLS. Read both through the
  // same org-scoped stable snapshot so the offline matcher sees the exact book/resolver pair
  // production would see, rather than a bare Financials query returning zero rows (C-1).
  const { financials, payerKeys } = await withOrg(
    orgId,
    async (tx) => {
      const financials = await tx.financials.findMany({
        where: { orgId },
        select: {
          id: true, grossRate: true, invoiceAccessorialCents: true, invoiceStatus: true, paidDate: true, paidAmountCents: true,
          load: {
            select: {
              id: true, loadNumber: true, vin: true, customerId: true, paymentMethod: true,
              customer: { select: { name: true, quickPayFeePercent: true } },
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
  const candidates: LoadCandidate[] = financials.map((f) => ({
    financialsId: f.id,
    loadNumber: f.load?.loadNumber ?? null,
    vin: f.load?.vin ?? null,
    customerId: f.load?.customerId ?? null,
    customerName: f.load?.customer?.name ?? "",
    // PARITY WITH PRODUCTION (match-boundary.ts): the matcher's "grossRateCents" is the invoice
    // FACE — haul rate plus approved accessorials — never the raw settlement gross (C-67).
    grossRateCents: invoiceFaceValueCents(f.grossRate, f.invoiceAccessorialCents),
    invoiceStatus: f.invoiceStatus,
    paidDate: f.paidDate ? f.paidDate.toISOString() : null,
    quickPayFeePercent: f.load?.customer?.quickPayFeePercent ?? null,
  }));
  const byRef = new Map<string, LoadCandidate[]>();
  const addKey = (raw: string | null | undefined, c: LoadCandidate) => {
    const key = normalizeRef(raw);
    if (!key) return;
    const b = byRef.get(key) ?? [];
    if (!b.some((x) => x.financialsId === c.financialsId)) b.push(c);
    byRef.set(key, b);
  };
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i], f = financials[i];
    addKey(c.loadNumber, c);
    const n = normalizeRef(c.loadNumber);
    if (n && /^\d+$/.test(n)) addKey(`10${n}`, c);
    addKey(c.vin, c);
    addKey(f.load?.order?.externalOrderId, c);
    for (const v of f.load?.order?.vehicles ?? []) addKey(v.normalizedVin, c);
  }
  const emailDoc = JSON.parse(readFileSync(emailsPath, "utf8")) as { emails: SweptEmail[] };
  /** financialsId → the matcher's exact-match evidence amount. */
  const matcherExact = new Map<string, number>();
  let n = 0;
  for (const e of emailDoc.emails) {
    for (const line of e.lines) {
      n++;
      const evidence: EvidenceForMatch = {
        evidenceId: `book-${n}`,
        payerLabel: line.payerLabel,
        customerId: payerKeys.get(normalizePayerName(line.payerLabel)) ?? null,
        claimedRef: line.claimedRef,
        normalizedRef: line.normalizedRef,
        amountCents: line.amountCents,
      };
      const r = matchEvidence(evidence, byRef.get(line.normalizedRef) ?? []);
      if (r.outcome === "exact" && r.matchedFinancialsId && line.amountCents !== null) {
        matcherExact.set(r.matchedFinancialsId, line.amountCents);
      }
    }
  }

  // ── decide ─────────────────────────────────────────────────────────────────────────
  const decisions: Decision[] = [];
  for (const f of financials) {
    const ln = f.load?.loadNumber ?? null;
    const claim = ln ? claims.get(ln) : undefined;
    const matched = matcherExact.get(f.id);
    if (!claim && matched === undefined) continue; // neither source speaks to this load

    const base = {
      loadNumber: ln ?? "?",
      customer: f.load?.customer?.name ?? "?",
      financialsId: f.id,
      status: f.invoiceStatus,
      grossCents: invoiceFaceValueCents(f.grossRate, f.invoiceAccessorialCents),
      docAmountCents: claim?.amountCents ?? null,
      matcherAmountCents: matched ?? null,
      reference: claim?.reference ?? null,
      paidDate: claim?.paidDate ?? null,
      evidence: claim?.evidence,
    };
    const skip = (reason: string) => decisions.push({ ...base, action: "skip", reason });

    if (f.invoiceStatus === "Paid") { skip("already Paid — nothing to do (idempotent)"); continue; }
    // A receipt is already on the ledger (a short-pay, a partial, production's own booking): a
    // second FULL payment from this audit would overpay the invoice. A human reconciles it.
    if ((f.paidAmountCents ?? 0) > 0) { skip(`already carries ${money(f.paidAmountCents)} of receipts — a full-amount booking would overpay; human decides`); continue; }
    if (!claim) { skip("matcher matched it but no payer document confirms it"); continue; }
    // PER-CLAIM exemption test read off the claim itself — not a global `!claimsPath` flag, and
    // not a parallel Set that a later `claims.set()` on the same loadNumber can leave stale.
    // Only a record validateClaimsFile stamped "claims-file" may book without the matcher; a
    // --syngin/--cox row sharing the `claims` Map carries its own source and still needs
    // 'exact', so it falls through to skip exactly as it did before --claims existed.
    if (matched === undefined && claim.source !== "claims-file") {
      skip("a payer document claims it but the matcher did not reach 'exact'"); continue;
    }
    if (matched !== undefined && matched !== claim.amountCents) { skip(`sources disagree on amount (matcher ${money(matched)} vs document ${money(claim.amountCents)})`); continue; }
    // The booking bar is the invoice FACE (haul rate + approved accessorials), the amount the
    // payer was billed — comparing to the bare haul rate would book an accessorial short-pay as
    // exact (billing audit 2026-09-10; no open invoice carries an accessorial today, so latent).
    const face = invoiceFaceValueCents(f.grossRate, f.invoiceAccessorialCents);
    if (claim.amountCents !== face) { skip(`payment ${money(claim.amountCents)} != invoice ${money(face)} — short/over-pay needs a human`); continue; }
    if (f.load?.paymentMethod === "COD" && ["Invoiced", "Sent", "Overdue"].includes(f.invoiceStatus)) {
      skip("COD load in a billed-unpaid status — markPaidTx would refuse"); continue;
    }
    // The reason must say what actually happened, not a constant: only claim this booking is
    // confirmed by BOTH sources when the matcher genuinely reached 'exact' for it. Everything
    // reaching this line with matched === undefined got here ONLY via the source "claims-file"
    // branch above, i.e. the deliberate single-source document-only path — say so explicitly,
    // and only for the source that path actually describes.
    const reason = matched !== undefined
      ? "confirmed by BOTH the matcher and the payer's document, amount equals the invoice face"
      : "payer document only (matcher structurally blocked: payer split across multiple Customer records), amount equals the invoice face";
    decisions.push({ ...base, action: "book", reason });
  }

  const toBook = decisions.filter((d) => d.action === "book");
  const skipped = decisions.filter((d) => d.action === "skip");
  const total = toBook.reduce((sum, d) => sum + (d.docAmountCents ?? 0), 0);

  console.error(`\n${EXECUTE ? "EXECUTING" : "DRY RUN"} — ${toBook.length} to book, ${money(total)}; ${skipped.length} skipped\n`);
  for (const d of toBook) console.error(`  BOOK ${d.loadNumber.padEnd(12)} ${d.customer.slice(0, 24).padEnd(24)} ${d.status.padEnd(8)} ${money(d.docAmountCents)} ref=${d.reference}`);
  for (const d of skipped) console.error(`  skip ${d.loadNumber.padEnd(12)} ${d.reason}`);

  if (!EXECUTE) {
    if (outPath) writeFileSync(outPath, JSON.stringify(decisions, null, 2));
    console.error(`\nDRY RUN — nothing written. Re-run with --execute to book.\n`);
    await prisma.$disconnect();
    return;
  }

  // ── execute ────────────────────────────────────────────────────────────────────────
  // Every run books under ITS OWN audit id: the requestId is the ledger's idempotency key, so a
  // hardcoded id would make a later audit's booking of the same invoice silently dedupe against
  // an earlier run's posting, and the actor would name the wrong audit in the AuditLog.
  const auditId = arg("audit-id");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(auditId)) throw new Error("--audit-id=YYYY-MM-DD is required with --execute");
  const actor = systemActor(orgId, `billing-audit-${auditId}`);
  const booked: Decision[] = [];
  const refused: { d: Decision; reason: string }[] = [];
  const failed: { d: Decision; error: string }[] = [];
  for (const d of toBook) {
    try {
      await withOrg(orgId, async (tx) => {
        await bookConfirmedPaymentTx(tx, orgId, actor, {
          requestId: `billing-audit-${auditId.replace(/-/g, "")}:${d.financialsId}`,
          financialsId: d.financialsId,
          amountCents: d.docAmountCents as number,
          paidDate: d.paidDate ? new Date(d.paidDate) : new Date(),
          paymentReference: d.reference,
          // The decisions above came from the pre-loop snapshot; the envelope re-decides on the
          // locked live row, so a payment booked while this runs is refused, never doubled.
          onlyIfUnpaid: true,
          verifiedAgainst: {
            loadNumber: d.loadNumber,
            payerReference: d.reference,
            documentAmountCents: d.docAmountCents,
            invoiceFaceCents: d.grossCents,
            matcherConfirmed: d.matcherAmountCents !== null,
            ...(d.evidence ?? {}),
          },
        });
      });
      booked.push(d);
      console.error(`  booked ${d.loadNumber} ${money(d.docAmountCents)}`);
    } catch (error) {
      if (error instanceof ConfirmedPaymentRefused) {
        refused.push({ d, reason: `${error.reason}: ${error.message}` });
        console.error(`  REFUSED ${d.loadNumber}: ${error.reason} — ${error.message}`);
        continue;
      }
      const msg = error instanceof MarkPaidError ? `${error.reason}: ${error.message}` : String(error);
      failed.push({ d, error: msg });
      console.error(`  FAILED ${d.loadNumber}: ${msg}`);
    }
  }
  console.error(`\nbooked ${booked.length} (${money(booked.reduce((s, d) => s + (d.docAmountCents ?? 0), 0))}), refused ${refused.length} (changed since the snapshot — review), failed ${failed.length}\n`);
  if (outPath) writeFileSync(outPath, JSON.stringify({ booked, refused, skipped, failed }, null, 2));
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
