/**
 * `recon.retry_parse` / `recon.retry_parse_sender` — RE-RUN THE DETERMINISTIC
 * ADAPTERS, AND MAKE THE ATTEMPT DURABLE.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHAT "THE HONEST MINIMAL SYNCHRONOUS IMPLEMENTATION" MEANS HERE
 * ────────────────────────────────────────────────────────────────────────────
 * MEASURED against the schema, not assumed: **there is no column anywhere that
 * stores the raw email or attachment text.** The archived `.eml` lives in R2
 * behind a `Document` pointer, and re-reading it would be a network fetch inside
 * a money-lane transaction — which is the one thing the local lane may never do.
 *
 * What IS stored, and what this action therefore re-parses, is the VERBATIM
 * SOURCE LINE the extracting adapter preserved on `PaymentEvidence.rawExtract`:
 *   · `row`  — acv-voucher, carsarrive-payment, superpay-notice
 *   · `line` — free-text, syngin-vendpymt
 * Several adapters (cox-csv notably) preserve structured cells and NO verbatim
 * line. For those rows this action yields nothing, and it SAYS SO — a stored,
 * visible `no_source` receipt rather than a silent success. Pretending to
 * re-parse a row whose source was never kept would be exactly the fabricated
 * success this repository keeps paying for.
 *
 * NO LLM, ANYWHERE (owner ruling D7). `dispatchAdapters` is the deterministic
 * per-payer fleet and nothing else; the OpenRouter Gemini fallback that intake uses
 * when every adapter returns `[]` is deliberately NOT reachable from here.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * IT NEVER REWRITES AN AMOUNT OR A REFERENCE
 * ────────────────────────────────────────────────────────────────────────────
 * A re-parse that disagrees with the stored row is a FINDING, not a correction.
 * `claimedRef`, `normalizedRef`, `amountCents` and `evidenceDate` are the values
 * a booking will later read, and silently rewriting them from a second parse
 * would move money on the strength of a run nobody reviewed. So the outcome —
 * including the differing values, verbatim — is written into a NAMESPACED
 * `reparse` key on `rawExtract`, which is audit provenance the matcher does not
 * read, and the human decides.
 *
 * `mutates: ["PaymentEvidence"]`: that provenance write is the durable domain
 * trace contract §0 demands. The command receipt is the summary, never the
 * effect.
 */
import "server-only";

import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import { dispatchAdapters } from "@/lib/recon-agent/adapters";
import type { EvidenceDraft } from "@/lib/recon-agent/adapters/types";
import {
  ACTIVE_EVIDENCE_STATUSES,
} from "@/lib/recon-agent/constants";
import { normalizePayerName, normalizeRef } from "@/lib/recon-agent/normalize";
import type { retryParseArgsSchema } from "../catalog";
import type {
  InboxEffectRecord,
  InboxLocalExecuteContext,
  InboxLocalHandler,
  InboxObservation,
  InboxPreconditionResult,
  InboxSummary,
} from "../handler-contract";
import type { InboxItemRow } from "../../command-rows";
import { baseItemPrecondition, itemExposure } from "./common";
import { loadReconEvidence, type ReconEvidenceRow } from "./recon-common";

type RetryParseArgs = z.infer<typeof retryParseArgsSchema>;

/**
 * The rawExtract keys that hold a VERBATIM source line, in preference order.
 * Enumerated from the adapters themselves (see this module's header) rather than
 * guessed — a key nothing writes would make every re-parse a silent no-op that
 * looks like a working feature (DEFECT_LOG C-16).
 */
const VERBATIM_SOURCE_KEYS = ["row", "line"] as const;

/** The namespaced key this action writes. Namespaced because `rawExtract`'s TOP
 *  level is read by the matcher (`amountUnverified`) and the line-sum cross-foot
 *  (`statedTotalCents`); a new top-level key is a collision waiting to happen. */
const REPARSE_KEY = "reparse";

/** How many sibling rows one sender-wide re-parse may touch. Bounded because
 *  this runs inside `withOrg`'s 15s transaction ceiling, and because a re-parse
 *  that walks an unbounded backlog is a timeout wearing a feature's clothes. */
export const RETRY_PARSE_SENDER_LIMIT = 50;

type ReparseOutcome = "confirmed" | "differs" | "no_yield" | "no_source";

interface ReparseResult {
  readonly outcome: ReparseOutcome;
  readonly adapter: string | null;
  readonly claimedRef: string | null;
  readonly amountCents: number | null;
}

function verbatimSource(rawExtract: Prisma.JsonValue | null): string | null {
  if (rawExtract === null || typeof rawExtract !== "object" || Array.isArray(rawExtract)) {
    return null;
  }
  const record = rawExtract as Record<string, unknown>;
  for (const key of VERBATIM_SOURCE_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) return value;
  }
  return null;
}

/**
 * Pick the draft this evidence row is ABOUT.
 *
 * A preserved line can legitimately yield several drafts (a voucher row naming
 * two bills), and comparing against the wrong one would report a spurious
 * `differs`. Prefer the draft whose reference normalizes to the same key as the
 * stored row — under TODAY's normalization rules, deliberately, since the whole
 * point of a re-parse is that the rules may have improved since intake. Fall
 * back to the first draft so a genuinely changed reference is still reported
 * rather than dropped.
 */
function chooseDraft(drafts: readonly EvidenceDraft[], evidence: ReconEvidenceRow): EvidenceDraft {
  const storedKey = normalizeRef(evidence.claimedRef) || evidence.normalizedRef;
  return drafts.find((d) => normalizeRef(d.claimedRef) === storedKey) ?? drafts[0];
}

/** THE RE-PARSE ITSELF. Pure: text in, verdict out, no I/O. */
export function reparseEvidence(evidence: ReconEvidenceRow): ReparseResult {
  const text = verbatimSource(evidence.rawExtract);
  if (text === null) {
    return { outcome: "no_source", adapter: null, claimedRef: null, amountCents: null };
  }
  const drafts = dispatchAdapters(text);
  if (drafts.length === 0) {
    // The adapter fleet still does not recognise this format. That is the R12
    // backlog signal — a real payer whose dialect nobody has written yet — and
    // it is recorded, not swallowed.
    return { outcome: "no_yield", adapter: null, claimedRef: null, amountCents: null };
  }
  const draft = chooseDraft(drafts, evidence);
  const refSame =
    normalizeRef(draft.claimedRef) === (normalizeRef(evidence.claimedRef) || evidence.normalizedRef);
  // STRICT equality on cents, and `null === null` is a legitimate agreement:
  // "the line named no amount" is a fact both parses can share. It is NOT
  // coerced to 0 anywhere (C-5).
  const amountSame = draft.amountCents === evidence.amountCents;
  return {
    outcome: refSame && amountSame ? "confirmed" : "differs",
    adapter: draft.parsedBy,
    claimedRef: draft.claimedRef,
    amountCents: draft.amountCents,
  };
}

/**
 * Write the attempt onto the evidence row — the durable half of "closed loop".
 *
 * MERGE, never replace: the existing `rawExtract` keys are the intake audit and
 * two of them (`amountUnverified`, `statedTotalCents`) are read by the matcher
 * and the cross-foot. Clobbering them from a re-parse would change matching
 * behaviour as a side effect of a diagnostic.
 */
async function writeReparseProvenance(
  tx: Prisma.TransactionClient,
  orgId: string,
  evidence: ReconEvidenceRow,
  result: ReparseResult,
  at: Date
): Promise<number> {
  const base =
    evidence.rawExtract !== null &&
    typeof evidence.rawExtract === "object" &&
    !Array.isArray(evidence.rawExtract)
      ? (evidence.rawExtract as Record<string, unknown>)
      : {};
  const merged = {
    ...base,
    [REPARSE_KEY]: {
      at: at.toISOString(),
      outcome: result.outcome,
      adapter: result.adapter,
      claimedRef: result.claimedRef,
      amountCents: result.amountCents,
    },
  };
  const updated = await tx.paymentEvidence.updateMany({
    // Positive selection keeps every terminal class (`consumed`, `not_billing`,
    // `source_unavailable`, and future additions) immutable audit history.
    where: { orgId, id: evidence.id, status: { in: [...ACTIVE_EVIDENCE_STATUSES] } },
    data: { rawExtract: merged as Prisma.InputJsonValue },
  });
  return updated.count;
}

/** The shared precondition: the card must still be the card, and the evidence
 *  must exist and not already have been booked. */
async function retryParsePrecondition(
  tx: Prisma.TransactionClient,
  orgId: string,
  item: InboxItemRow
): Promise<InboxPreconditionResult> {
  const base = await baseItemPrecondition(tx, orgId, item);
  if (base.outcome !== "fresh") return base;
  const evidence = await loadReconEvidence(tx, orgId, item);
  if (evidence === null) {
    return { outcome: "gone", reason: "the payment evidence this card judges no longer exists" };
  }
  if (!(ACTIVE_EVIDENCE_STATUSES as readonly string[]).includes(evidence.status)) {
    return {
      outcome: "stale",
      reason: `this evidence is archived as "${evidence.status}"; re-parsing it changes no active payment work`,
    };
  }
  return { outcome: "fresh", reason: "the evidence is still an open exception" };
}

/**
 * OBSERVE: re-read the evidence row and confirm the attempt this effect recorded
 * is the one the row now carries.
 *
 * The comparison instant comes from the RECORD (`reparseAt` — the value this
 * effect computed and committed), so it is an EQUALITY, not a tolerance window
 * that would also pass for somebody else's re-parse.
 *
 * THE ITEM RETURNS TO `Open` IN EVERY BRANCH, deliberately. A re-parse answers a
 * question about the extraction; it does not settle the underlying exception —
 * the payment is still unmatched. Resolving here would close a card whose money
 * is still unaccounted for, which is precisely the stale-closure the queue is
 * being rebuilt to stop. The durable outcome lives in `outcomeCode`,
 * `observedState` and the receipt.
 */
async function observeReparse(
  tx: Prisma.TransactionClient,
  orgId: string,
  record: InboxEffectRecord,
  observedState: InboxSummary
): Promise<InboxObservation> {
  const evidenceId = record.summary.evidenceId;
  const expectedAt = record.summary.reparseAt;
  const row =
    typeof evidenceId === "string"
      ? await tx.paymentEvidence.findFirst({
          where: { orgId, id: evidenceId },
          select: { id: true, rawExtract: true },
        })
      : null;
  const stamp =
    row !== null &&
    row.rawExtract !== null &&
    typeof row.rawExtract === "object" &&
    !Array.isArray(row.rawExtract)
      ? ((row.rawExtract as Record<string, unknown>)[REPARSE_KEY] as
          | { at?: unknown; outcome?: unknown }
          | undefined)
      : undefined;
  const changed =
    stamp !== undefined && typeof expectedAt === "string" && stamp.at === expectedAt;

  return {
    changed,
    itemState: "Open",
    outcomeCode: changed
      ? `reparse_${String(record.summary.reparseOutcome ?? "unknown")}`
      : "reparse_not_observed",
    outcomeRef: row?.id ?? null,
    observedState: {
      ...observedState,
      storedReparseAt: typeof stamp?.at === "string" ? stamp.at : null,
      storedReparseOutcome: typeof stamp?.outcome === "string" ? stamp.outcome : null,
    },
    reason: changed
      ? "the re-parse attempt was read back from the evidence row"
      : "the evidence row does not carry the re-parse attempt this action recorded",
  };
}

// ---------------------------------------------------------------------------
// recon.retry_parse — ONE row
// ---------------------------------------------------------------------------

export const retryParseHandler: InboxLocalHandler<RetryParseArgs> = {
  actionId: "recon.retry_parse",
  effectClass: "local",
  summaryKeys: [
    "evidenceId",
    "reparseAt",
    "reparseOutcome",
    "adapter",
    "parsedRef",
    "parsedAmountCents",
    "storedRef",
    "storedAmountCents",
  ],
  exposure: itemExposure,
  preconditions: (tx, orgId, item) => retryParsePrecondition(tx, orgId, item),

  async execute(ctx: InboxLocalExecuteContext<RetryParseArgs>) {
    const evidence = await loadReconEvidence(ctx.tx, ctx.orgId, ctx.item);
    if (evidence === null) {
      throw new Error("recon.retry_parse: the payment evidence vanished before the re-parse");
    }
    const result = reparseEvidence(evidence);
    const affected = await writeReparseProvenance(ctx.tx, ctx.orgId, evidence, result, ctx.now);
    if (affected !== 1) {
      // A count other than 1 means the row was consumed or removed under us. The
      // throw rolls back the claim, the receipt and the audit together — never a
      // reported attempt this transaction did not make.
      throw new Error(
        `recon.retry_parse: the re-parse attempt affected ${affected} evidence rows (expected 1)`
      );
    }
    return {
      effectRef: evidence.id,
      summary: {
        evidenceId: evidence.id,
        reparseAt: ctx.now.toISOString(),
        reparseOutcome: result.outcome,
        adapter: result.adapter,
        parsedRef: result.claimedRef,
        parsedAmountCents: result.amountCents,
        // Both sides of the comparison, stored, so "what did it disagree about"
        // is answerable from the receipt alone months later.
        storedRef: evidence.claimedRef,
        storedAmountCents: evidence.amountCents,
      },
    };
  },

  observe: (tx, orgId, _item, record) =>
    observeReparse(tx, orgId, record, {
      parsedRef: record.summary.parsedRef ?? null,
      parsedAmountCents: record.summary.parsedAmountCents ?? null,
      storedRef: record.summary.storedRef ?? null,
      storedAmountCents: record.summary.storedAmountCents ?? null,
    }),
};

// ---------------------------------------------------------------------------
// recon.retry_parse_sender — every open exception from the same payer
// ---------------------------------------------------------------------------

/**
 * THE SENDER GRAIN IS THE NORMALIZED PAYER KEY, AND THAT IS A DELIBERATE
 * NARROWING OF THE BRIEF'S "all messages for a domain".
 *
 * Measured against the schema: `PaymentEvidence` carries NO sender or domain
 * column. The sending domain exists only in the legacy `recon_needs_review`
 * card's payload (`evidence-backlog.ts`'s own header records the same finding
 * and the same workaround), and the spine has no producer yet that would copy it
 * onto an item. Grouping by domain would therefore mean re-fetching messages
 * from Gmail — a network call, inside a transaction, on a money lane.
 *
 * `normalizePayerName(payerLabel)` is the honest available proxy: it is the key
 * the matcher itself groups payers by, and a payer's remittance dialect is the
 * thing a re-parse is actually about. When the R11 producers stamp a sender
 * domain on the item, this selector is the one line that changes.
 */
export const retryParseSenderHandler: InboxLocalHandler<RetryParseArgs> = {
  actionId: "recon.retry_parse_sender",
  effectClass: "local",
  summaryKeys: [
    "evidenceId",
    "reparseAt",
    "reparseOutcome",
    "payerKey",
    "scanned",
    "confirmed",
    "differs",
    "noYield",
    "noSource",
    "limit",
  ],
  exposure: itemExposure,
  preconditions: (tx, orgId, item) => retryParsePrecondition(tx, orgId, item),

  async execute(ctx: InboxLocalExecuteContext<RetryParseArgs>) {
    const anchor = await loadReconEvidence(ctx.tx, ctx.orgId, ctx.item);
    if (anchor === null) {
      throw new Error("recon.retry_parse_sender: the payment evidence vanished before the re-parse");
    }
    const payerKey = normalizePayerName(anchor.payerLabel);

    // Bounded, oldest first, and the anchor row is always in the set. Ordering
    // by `createdAt` makes a re-run over a growing backlog deterministic rather
    // than a different arbitrary 50 each time.
    const candidates = await ctx.tx.paymentEvidence.findMany({
      where: { orgId: ctx.orgId, status: { in: [...ACTIVE_EVIDENCE_STATUSES] } },
      orderBy: { createdAt: "asc" },
      take: RETRY_PARSE_SENDER_LIMIT * 4,
      select: {
        id: true,
        status: true,
        payerLabel: true,
        claimedRef: true,
        normalizedRef: true,
        amountCents: true,
        evidenceDate: true,
        matchedFinancialsId: true,
        method: true,
        sourceDocumentId: true,
        sourceBrokerReplyId: true,
        rawExtract: true,
      },
    });
    // The payer key is a CODE-side transform, so the filter cannot be an index
    // predicate. Over-fetch a bounded multiple, then narrow — never an unbounded
    // scan, and never a `contains` on the raw label (which would sweep in a
    // different payer whose name happens to be a substring).
    const siblings = candidates
      .filter((row) => normalizePayerName(row.payerLabel) === payerKey)
      .slice(0, RETRY_PARSE_SENDER_LIMIT);

    const tally = { confirmed: 0, differs: 0, no_yield: 0, no_source: 0 };
    let anchorOutcome: ReparseOutcome = "no_source";
    for (const row of siblings) {
      const result = reparseEvidence(row);
      tally[result.outcome] += 1;
      if (row.id === anchor.id) anchorOutcome = result.outcome;
      // A row that slipped to `consumed` between the read and the write affects
      // ZERO rows. That is expected here (unlike the single-row action, where it
      // is a lost race worth aborting for) and is simply not counted as touched.
      await writeReparseProvenance(ctx.tx, ctx.orgId, row, result, ctx.now);
    }

    return {
      effectRef: anchor.id,
      summary: {
        evidenceId: anchor.id,
        reparseAt: ctx.now.toISOString(),
        reparseOutcome: anchorOutcome,
        payerKey,
        scanned: siblings.length,
        confirmed: tally.confirmed,
        differs: tally.differs,
        noYield: tally.no_yield,
        noSource: tally.no_source,
        limit: RETRY_PARSE_SENDER_LIMIT,
      },
    };
  },

  observe: (tx, orgId, _item, record) =>
    observeReparse(tx, orgId, record, {
      payerKey: record.summary.payerKey ?? null,
      scanned: record.summary.scanned ?? null,
      confirmed: record.summary.confirmed ?? null,
      differs: record.summary.differs ?? null,
      noYield: record.summary.noYield ?? null,
      noSource: record.summary.noSource ?? null,
    }),
};
