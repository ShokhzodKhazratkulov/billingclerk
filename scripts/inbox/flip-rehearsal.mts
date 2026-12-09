/**
 * THE FLIP-DAY RE-DERIVE DIFF — owner ruling D11's HARD GATE.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHY THIS SCRIPT IS THE ONLY THING STANDING WHERE A SHADOW WINDOW WOULD BE
 * ────────────────────────────────────────────────────────────────────────────
 * The plan recommended a ten-business-day shadow trial: run the new intake
 * beside the old queue, compare daily, and let divergence surface for free. The
 * owner overruled it (D11):
 *
 *   "NO SHADOW TRIAL. … The mandatory hard gate is instead the FLIP-DAY
 *    RE-DERIVE DIFF: on flip day the new intake re-derives from live domain
 *    state and the diff of open cards against the legacy queue must be
 *    explained item by item before the delete lands."
 *
 * and named the consequence explicitly: "without a shadow window, the flip-day
 * diff is the ONLY chance to catch a `dedupeKey` formula bug that silently
 * merges or splits cards. It is therefore a HARD GATE — an unexplained entry in
 * that diff blocks the delete."
 *
 * So this script exists to make that diff producible, and it answers three
 * questions, per item, with dollars:
 *
 *   REAPPEARS       — a legacy open card the new derivation reproduces.
 *   DOES NOT REAPPEAR — a legacy open card the new derivation does NOT produce,
 *                     WITH A STATED REASON. D12 says this is "a FINDING to
 *                     investigate, not data loss (the money is still in
 *                     Financials)" — but a finding with no reason beside it is
 *                     indistinguishable from a bug, which is why every entry
 *                     carries one.
 *   NEW             — a card the new derivation produces that the legacy queue
 *                     never showed. Not automatically good news: a flood of
 *                     these is the "split" half of the dedupeKey failure mode.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * READ-ONLY, AND STRUCTURALLY SO
 * ────────────────────────────────────────────────────────────────────────────
 * Every database call below is a `findMany` / `count` inside `withOrg`. The
 * script imports the producers' PURE derivation (`computeMatches`,
 * `evaluateLoadFindings`, the `inboxDedupeKey` formulas) and never
 * `upsertInboxItem`, so there is no code path from this file to a write. That
 * is deliberate: a rehearsal that could mutate the thing it measures is not a
 * rehearsal.
 *
 * It also runs BEFORE the archive migration, against the pre-flip database —
 * which is the only moment the legacy queue still has rows to diff against.
 *
 * Usage (read-only, against prod):
 *   DOTENV_CONFIG_PATH=.env.local npx tsx --tsconfig scripts/inbox/tsconfig.json \
 *     scripts/inbox/flip-rehearsal.mts
 */
import "dotenv/config";
import prismaDefault from "@/lib/db";

/**
 * ESM/CJS INTEROP, measured not assumed. Run through `tsx` with this directory's
 * `module: "esnext"` tsconfig, the default import of `@/lib/db` can arrive as
 * the module NAMESPACE rather than the client itself — the first live run of
 * this script failed with "prisma.$disconnect is not a function", which is that
 * shape and nothing else. Unwrap once, here, rather than have every call site
 * discover it.
 */
const prisma =
  (prismaDefault as unknown as { default?: typeof prismaDefault }).default ?? prismaDefault;
import { withOrg } from "@/lib/with-org";
import { formatUSD } from "@/lib/money";
import { inboxDedupeKey } from "@/lib/inbox/contract";
import { computeMatches, actionTypeFor } from "@/lib/recon-agent/run";
import { RECON_AGENT, RECON_NEEDS_REVIEW_ACTION } from "@/lib/recon-agent/constants";
import { VERIFY_AGENT } from "@/lib/verify-agent/constants";
import { VERIFY_ACTION_TYPE, VERIFY_CHECK_TYPES } from "@/lib/verify-agent/checks";
import { AR_AGENT } from "@/lib/ar-agent/dunning-payload";

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

type Verdict = "REAPPEARS" | "GONE" | "NEW";

interface DiffRow {
  verdict: Verdict;
  agent: string;
  kind: string;
  /** The card-class identity under the NEW formulas. */
  dedupeKey: string;
  entityId: string;
  /** Integer cents, or null when nothing is derivable (NEVER 0 — C-5). */
  exposureCents: number | null;
  /** MANDATORY for a GONE row. The whole gate is this column. */
  reason: string;
}

// ---------------------------------------------------------------------------
// Legacy side — what the old queue is showing RIGHT NOW
// ---------------------------------------------------------------------------

interface LegacyCard {
  id: string;
  agent: string;
  actionType: string;
  entityId: string;
  payload: string;
}

/**
 * Every OPEN legacy card. "Open" is `Proposed` for all three agents plus
 * `Edited` for AR (a human's prose edit does not decide the card), which is
 * exactly the set the legacy list route rendered as awaiting a decision.
 */
async function readLegacyOpenCards(orgId: string): Promise<LegacyCard[]> {
  return withOrg(orgId, (tx) =>
    tx.$queryRawUnsafe<LegacyCard[]>(
      `SELECT id, agent, "actionType", "entityId", payload
         FROM "AgentAction"
        WHERE "orgId" = $1 AND status IN ('Proposed', 'Edited')
        ORDER BY "createdAt" ASC`,
      orgId
    )
  );
}

/** The legacy projection's own open set, counted only — the two must agree, and
 *  a divergence here is itself a finding (the dual-write dropped a row). */
async function countLegacyProjectionOpen(orgId: string): Promise<number> {
  const rows = await withOrg(orgId, (tx) =>
    tx.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*)::bigint AS n FROM "NeedsAttentionItem"
        WHERE "orgId" = $1 AND state IN ('Open','Processing','Escalated','Blocked')`,
      orgId
    )
  );
  return rows[0] === undefined ? 0 : Number(rows[0].n);
}

/** The dedupeKey the NEW producers would mint for a legacy card, or null when
 *  the card's family has no successor (which is itself an explained outcome). */
function newKeyForLegacyCard(card: LegacyCard): { key: string; kind: string } | null {
  if (card.agent === RECON_AGENT) {
    if (card.actionType === RECON_NEEDS_REVIEW_ACTION) {
      return {
        key: inboxDedupeKey.reconNeedsReview(card.entityId),
        kind: RECON_NEEDS_REVIEW_ACTION,
      };
    }
    return { key: inboxDedupeKey.recon(card.entityId), kind: card.actionType };
  }
  if (card.agent === VERIFY_AGENT) {
    const checkType = checkTypeOfVerifyAction(card.actionType);
    if (checkType === null) return null;
    return { key: inboxDedupeKey.verify(card.entityId, checkType), kind: card.actionType };
  }
  if (card.agent === AR_AGENT) {
    const financialsId = readJson<{ financialsId?: unknown }>(card.payload)?.financialsId;
    if (typeof financialsId !== "string" || !financialsId) return null;
    return { key: inboxDedupeKey.arDunning(financialsId), kind: "ar_dunning_draft" };
  }
  return null;
}

/**
 * `verify_no_doc` → `no-doc`. THE REVERSE OF `VERIFY_ACTION_TYPE`, and it must
 * be built from that map rather than derived from the string.
 *
 * MEASURED BUG (adversarial panel on the first rehearsal run, and it invalidated
 * that run's verify numbers entirely). The first cut of this function stripped
 * the `verify_` prefix and returned the remainder — `no_doc`, with an
 * UNDERSCORE. But `VERIFY_CHECK_TYPES` are HYPHENATED (`no-doc`,
 * `post-doc-drift`, …), and `verify_no_doc` is the separately-spelled
 * `actionType`, not a mechanical transform of the check type. So every legacy
 * verify card produced `verify:v1:<load>:no_doc` while the live derivation
 * produced `verify:v1:<load>:no-doc`, the two could never match, and 100% of
 * verify cards were reported as GONE *and* NEW simultaneously — the exact
 * "silently merges or splits cards" failure D11 names this gate as existing to
 * catch, committed by the gate itself.
 *
 * Inverting the declared map makes that class unreachable: a check type this
 * function does not know is one `VERIFY_ACTION_TYPE` does not contain.
 */
const CHECK_TYPE_BY_ACTION_TYPE: ReadonlyMap<string, string> = new Map(
  VERIFY_CHECK_TYPES.map((checkType) => [VERIFY_ACTION_TYPE[checkType], checkType])
);

function checkTypeOfVerifyAction(actionType: string): string | null {
  return CHECK_TYPE_BY_ACTION_TYPE.get(actionType) ?? null;
}

function readJson<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// New side — what the producers WOULD mint, derived from live domain state
// ---------------------------------------------------------------------------

interface DerivedCard {
  agent: string;
  kind: string;
  dedupeKey: string;
  entityId: string;
  exposureCents: number | null;
}

/**
 * RECON. The exact derivation `sweepEvidence` performs, minus the writes:
 * re-read the still-unresolved evidence, run the PURE matcher over live loads,
 * and read off the (kind, dedupeKey) each result would card.
 *
 * The sweep set matches `runReconAgent`'s: evidence still `unmatched`/`held`.
 * Cards that are open TODAY against evidence that has since settled will not
 * appear here — and that is the single largest expected source of GONE rows,
 * which is the point of running this at all.
 */
async function deriveReconCards(orgId: string): Promise<DerivedCard[]> {
  const open = await withOrg(orgId, (tx) =>
    tx.paymentEvidence.findMany({
      where: { orgId, status: { in: ["unmatched", "held"] } },
      select: { id: true, amountCents: true },
    })
  );
  if (open.length === 0) return [];
  const amountById = new Map(open.map((e) => [e.id, e.amountCents]));
  const results = await computeMatches(
    orgId,
    open.map((e) => e.id)
  );
  return results.map((r) => ({
    agent: "recon",
    kind: actionTypeFor(r),
    dedupeKey: inboxDedupeKey.recon(r.evidenceId),
    entityId: r.evidenceId,
    // The producer prices a recon card by the EVIDENCE amount first
    // (`exposure.ts`'s precedence order) — the money the payer's document named.
    exposureCents: amountById.get(r.evidenceId) ?? null,
  }));
}

/**
 * RECON needs-review. These are not derived from domain state at all: a
 * needs-review card records that an email arrived and yielded nothing. There is
 * no re-derivation that can reproduce it (the mailbox cursor has moved on), so
 * every open one is reported as GONE with that reason stated. That is honest —
 * and it is exactly the kind of entry D11 requires to be explained rather than
 * discovered later.
 */
const NEEDS_REVIEW_REASON =
  "needs-review cards record a PAST email that yielded no evidence; they are not " +
  "re-derivable from domain state. The archived .eml is retained and the evidence " +
  "surface still lists it — nothing is lost, but the card does not re-mint.";

/**
 * VERIFY. `evaluateLoadFindings` over every judgeable load, exactly as
 * `computeFindings` does — reached through the run module so there is one
 * implementation, not a rehearsal-shaped copy of it.
 */
async function deriveVerifyCards(orgId: string): Promise<DerivedCard[]> {
  const { computeFindingsForRehearsal } = await import("@/lib/verify-agent/run");
  const findings = await computeFindingsForRehearsal(orgId);
  return [...findings.values()].map((f) => ({
    agent: "verify",
    // THE DECLARED MAP, not a string concat. `verify_${checkType}` yields
    // `verify_no-doc`, which is not a real `actionType` — it made every verify
    // row render as "the live re-derive reaches a DIFFERENT verdict" when the
    // verdict was identical. Same root cause as the key bug above, and the same
    // fix: the spelling of an actionType is DECLARED in `VERIFY_ACTION_TYPE`,
    // never derived from the check type.
    kind: VERIFY_ACTION_TYPE[f.checkType],
    dedupeKey: inboxDedupeKey.verify(f.payload.loadId, f.checkType),
    entityId: f.payload.loadId,
    // A verify card is priced by its load's invoice; the rehearsal reads the
    // same open balance `exposure.ts` would, below.
    exposureCents: null,
  }));
}

/**
 * AR. The proposer is a long pipeline (risk → ladder → cooldown → caps →
 * pauses → templates) and it is NOT re-run here: doing so would need the whole
 * of `runArAgentPass`, which writes. Instead the rehearsal reports the AR side
 * as UNDERIVED and lists each open draft's invoice, so a reader can check the
 * invoices by hand. Claiming a derivation this script did not perform would be
 * exactly the kind of unmeasured assertion the gate exists to prevent.
 */
const AR_UNDERIVED_REASON =
  "the AR proposer is not re-run by the rehearsal (its pipeline writes); this row " +
  "reports the legacy draft's own invoice so it can be checked by hand. The draft " +
  "re-mints on the next AR cron if the invoice is still chaseable and outside the " +
  "4-day send cooldown.";

// ---------------------------------------------------------------------------
// Pricing (read-only) — the SAME rule `exposure.ts` applies
// ---------------------------------------------------------------------------

async function priceInvoices(
  orgId: string,
  financialsIds: readonly string[]
): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  if (financialsIds.length === 0) return out;
  const rows = await withOrg(orgId, (tx) =>
    tx.financials.findMany({
      where: { orgId, id: { in: [...financialsIds] } },
      select: { id: true, grossRate: true, paidAmountCents: true },
    })
  );
  for (const row of rows) {
    if (!Number.isInteger(row.grossRate)) {
      out.set(row.id, null);
      continue;
    }
    out.set(
      row.id,
      row.paidAmountCents === null ? row.grossRate : row.grossRate - row.paidAmountCents
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

function money(cents: number | null): string {
  // NEVER "$0.00" for unknown (C-5): an unpriced row says so in words.
  return cents === null ? "unpriced" : formatUSD(cents);
}

function printTable(title: string, rows: readonly DiffRow[]): void {
  console.log(`\n${"=".repeat(100)}\n${title}  (${rows.length})\n${"=".repeat(100)}`);
  if (rows.length === 0) {
    console.log("  (none)");
    return;
  }
  for (const r of rows) {
    console.log(
      `  ${r.verdict.padEnd(10)} ${r.agent.padEnd(8)} ${r.kind.padEnd(24)} ` +
        `${money(r.exposureCents).padStart(12)}  ${r.dedupeKey}`
    );
    // An EMPTY reason on a GONE row is the gate's failure signal, so it must be
    // the loudest line in the report — not an absent one.
    if (r.reason) console.log(`             └─ ${r.reason}`);
    else if (r.verdict === "GONE") {
      console.log(`             └─ ❌ UNEXPLAINED — no successor formula for this card family`);
    }
  }
  const priced = rows.filter((r) => r.exposureCents !== null);
  const total = priced.reduce((sum, r) => sum + (r.exposureCents ?? 0), 0);
  console.log(
    `  ── ${rows.length} cards · ${formatUSD(total)} across ${priced.length} priced · ` +
      `${rows.length - priced.length} unpriced`
  );
}

async function main(): Promise<void> {
  const orgs = await prisma.organization.findMany({ select: { id: true, name: true } });
  console.log(`FLIP REHEARSAL — READ-ONLY. ${orgs.length} organization(s).`);
  console.log(`Ruling D11: every non-reappearing card below must carry a stated reason.\n`);

  for (const org of orgs) {
    const legacy = await readLegacyOpenCards(org.id);
    const projectionOpen = await countLegacyProjectionOpen(org.id);
    console.log(`\n${"#".repeat(100)}`);
    console.log(`# ORG ${org.name} (${org.id})`);
    console.log(`# legacy AgentAction open: ${legacy.length}   projection open: ${projectionOpen}`);
    if (legacy.length !== projectionOpen) {
      console.log(
        `# ⚠ THE TWO LEGACY HALVES DISAGREE by ${Math.abs(legacy.length - projectionOpen)}. ` +
          `That is a pre-existing dual-write gap, and it is a finding in its own right.`
      );
    }
    console.log(`${"#".repeat(100)}`);

    const derived = [...(await deriveReconCards(org.id)), ...(await deriveVerifyCards(org.id))];
    const derivedByKey = new Map(derived.map((d) => [d.dedupeKey, d]));

    // Price the verify side from its loads' invoices (one query for the batch).
    const verifyLoadIds = derived.filter((d) => d.agent === "verify").map((d) => d.entityId);
    if (verifyLoadIds.length > 0) {
      const invoices = await withOrg(org.id, (tx) =>
        tx.financials.findMany({
          where: { orgId: org.id, loadId: { in: verifyLoadIds } },
          select: { loadId: true, grossRate: true, paidAmountCents: true },
        })
      );
      const byLoad = new Map(invoices.map((i) => [i.loadId, i]));
      for (const d of derived) {
        if (d.agent !== "verify") continue;
        const inv = byLoad.get(d.entityId);
        if (inv === undefined || !Number.isInteger(inv.grossRate)) continue;
        d.exposureCents =
          inv.paidAmountCents === null ? inv.grossRate : inv.grossRate - inv.paidAmountCents;
      }
    }

    // Price the AR legacy drafts by their representative invoice.
    const arInvoiceIds = legacy
      .filter((c) => c.agent === AR_AGENT)
      .map((c) => readJson<{ financialsId?: string }>(c.payload)?.financialsId)
      .filter((v): v is string => typeof v === "string" && v.length > 0);
    const arPrices = await priceInvoices(org.id, arInvoiceIds);

    const reappears: DiffRow[] = [];
    const gone: DiffRow[] = [];
    const matchedKeys = new Set<string>();

    for (const card of legacy) {
      const mapped = newKeyForLegacyCard(card);
      if (mapped === null) {
        // UNEXPLAINED, DELIBERATELY — and this is the branch that makes the gate
        // real rather than decorative.
        //
        // MEASURED (adversarial panel): the first cut stamped a constant
        // sentence here, so EVERY `gone` row carried a non-empty `reason` and
        // the `unexplained` filter below could never match — `process.exitCode`
        // was unreachable and the run always "passed". A gate that cannot fail
        // is not a gate.
        //
        // A card reaching here is one whose FAMILY the flip does not know how to
        // re-key: an agent nothing recognises, a verify `actionType` absent from
        // `VERIFY_ACTION_TYPE`, or an AR draft whose frozen payload carries no
        // representative invoice. That is precisely "a card the new system
        // cannot account for", which D11 says BLOCKS the delete — so it is left
        // with an EMPTY reason and fails the run. The four known families keep
        // their stamped explanations below.
        gone.push({
          verdict: "GONE",
          agent: card.agent,
          kind: card.actionType,
          dedupeKey: "(NO SUCCESSOR FORMULA)",
          entityId: card.entityId,
          exposureCents: null,
          reason: "",
        });
        continue;
      }

      if (card.agent === AR_AGENT) {
        const financialsId = readJson<{ financialsId?: string }>(card.payload)?.financialsId ?? "";
        gone.push({
          verdict: "GONE",
          agent: card.agent,
          kind: mapped.kind,
          dedupeKey: mapped.key,
          entityId: financialsId,
          exposureCents: arPrices.get(financialsId) ?? null,
          reason: AR_UNDERIVED_REASON,
        });
        continue;
      }

      if (card.actionType === RECON_NEEDS_REVIEW_ACTION) {
        gone.push({
          verdict: "GONE",
          agent: card.agent,
          kind: mapped.kind,
          dedupeKey: mapped.key,
          entityId: card.entityId,
          exposureCents: null,
          reason: NEEDS_REVIEW_REASON,
        });
        continue;
      }

      const hit = derivedByKey.get(mapped.key);
      if (hit === undefined) {
        gone.push({
          verdict: "GONE",
          agent: card.agent,
          kind: mapped.kind,
          dedupeKey: mapped.key,
          entityId: card.entityId,
          exposureCents: null,
          reason:
            card.agent === RECON_AGENT
              ? "the evidence row is no longer unmatched/held — it settled (matched, " +
                "consumed, or already booked) since the card was cut, so the re-derive " +
                "produces nothing for it. This is the stale-card class the closure " +
                "verifier exists to kill (D12)."
              : "the load no longer produces this finding — the discrepancy was resolved, " +
                "the document was attached, or the load left the judgeable set (COD, " +
                "cancelled, pre-cutoff).",
        });
        continue;
      }

      matchedKeys.add(mapped.key);
      reappears.push({
        verdict: "REAPPEARS",
        agent: hit.agent,
        // A kind CHANGE is not a miss but it IS worth seeing: the same subject,
        // a different verdict.
        kind: hit.kind === mapped.kind ? hit.kind : `${mapped.kind} → ${hit.kind}`,
        dedupeKey: hit.dedupeKey,
        entityId: hit.entityId,
        exposureCents: hit.exposureCents,
        reason: hit.kind === mapped.kind ? "" : "the live re-derive reaches a DIFFERENT verdict",
      });
    }

    const fresh: DiffRow[] = derived
      .filter((d) => !matchedKeys.has(d.dedupeKey))
      .map((d) => ({
        verdict: "NEW" as const,
        agent: d.agent,
        kind: d.kind,
        dedupeKey: d.dedupeKey,
        entityId: d.entityId,
        exposureCents: d.exposureCents,
        reason:
          "the live derivation produces this card and the legacy queue does not show it — " +
          "either genuinely new work, or a card the legacy sweep expired and never re-cut.",
      }));

    printTable("REAPPEARS — the new derivation reproduces these", reappears);
    printTable("DOES NOT REAPPEAR — every row MUST carry a reason (D11)", gone);
    printTable("NEW — the legacy queue never showed these", fresh);

    const unexplained = gone.filter((r) => r.reason.trim().length === 0);
    console.log(
      `\nORG TOTALS: ${reappears.length} reappear · ${gone.length} do not · ${fresh.length} new`
    );
    if (unexplained.length > 0) {
      console.log(
        `\n❌ ${unexplained.length} UNEXPLAINED non-reappearing card(s). D11: an unexplained ` +
          `entry in this diff BLOCKS the delete.`
      );
      process.exitCode = 1;
    }
  }

  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
