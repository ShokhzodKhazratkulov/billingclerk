/**
 * AR-agent — deterministic dunning email templates (Stage 3, part c).
 *
 * DESIGN DOCTRINE (locked by owner review): v1 has NO runtime LLM. Email wording
 * is typed templates with REAL numbers interpolated — no model call, so the agent
 * is testable, free per run, and explainable. Money is formatted at the render
 * edge via money.ts (formatUSD over integer cents); we never re-derive amounts.
 *
 * PURE + client-safe: imports only money.ts + date-utils.ts (both pure, zero
 * server deps — C-8-safe). No db/with-org/fetch here.
 *
 * ── THE FUTURE-LLM HOOK POINT ──────────────────────────────────────────────
 * `renderDunningTemplate` returns a fully-formed {subject, body}. If we later want
 * an LLM to REWRITE the wording (warmer tone for a good broker, firmer for a
 * chronic-late one), the ONE seam is `polishDraft` below: the caller passes the
 * deterministic draft + the structured facts through it, an LLM rewrites the prose,
 * and — critically — the NUMBERS (amounts, dueDate, days past due) are the same
 * interpolated values, never model-generated. v1 wires the identity polish
 * (returns the draft unchanged). Swapping in a real LLM call touches ONLY that
 * function; every template test still pins the deterministic draft. Money math
 * NEVER moves into the model (locked doctrine).
 * ───────────────────────────────────────────────────────────────────────────
 */
import { formatUSD } from "@/lib/money";
import { formatDateUTC } from "@/lib/date-utils";

/**
 * Escalation level of one dunning touch — the comment-documented Int ladder shared
 * with DunningEvent.level (schema:1109) and propose.ts. 1 gentle | 2 firm | 3 final
 * notice (all three are broker EMAILS) | 4 flag-for-a-human-call (an INTERNAL note,
 * NOT an email — a human phones). Kept as a union so a bad level is a type error.
 */
export type DunningLevel = 1 | 2 | 3 | 4;

/**
 * One open invoice's facts for the template — real numbers, already integer cents.
 *
 * CONSOLIDATED-DUNNING GRAIN (owner-approved): this IS the design's per-invoice
 * `invoices[]` entry. `financialsId` + `perInvoiceLevel` don't affect the WORDING
 * (they'd be redundant in a single-invoice email) but ARE carried in the payload
 * context so (a) the EXECUTOR can fan ONE broker send out into ONE DunningEvent per
 * covered invoice — keeping per-invoice never-downgrade/cooldown/priorLevel3Cycles
 * history working — and (b) the BILLING SURFACE can key the one broker action to
 * every covered invoice ROW. `financialsId` is the executor's routing key;
 * `perInvoiceLevel` is the level THIS invoice's own ladder warranted (the broker
 * proposal's level is the MAX of these).
 */
export interface DunningLineItem {
  /** The Financials row this line covers — the executor's DunningEvent routing key
   *  and the billing surface's row key. */
  financialsId: string;
  /** OUR invoice number if one exists; NULL in prod (numbered invoicing unused). */
  invoiceNumber: string | null;
  /** Load number — the fallback reference when invoiceNumber is NULL (prod reality). */
  loadNumber: string | null;
  /** Last-resort reference when BOTH invoiceNumber and loadNumber are null (load id). */
  loadId: string;
  /** Billed amount, integer cents. */
  grossRateCents: number;
  /** Canonical due date (Financials.dueDate). */
  dueDate: Date | string | null;
  /** Signed calendar days past due (positive = overdue by N days). */
  daysPastDue: number;
  /** The ladder level THIS invoice alone warranted (1–4). The broker proposal's
   *  level is the MAX of these; carried so history + surfaces can reason per-invoice. */
  perInvoiceLevel: DunningLevel;
}

/**
 * Everything a template needs, all real values (no placeholders). CONSOLIDATED
 * grain: ONE context per BROKER, not per invoice. `items` (the design's
 * `invoices[]`) lists every past-norm invoice this touch covers; `level` is the MAX
 * per-invoice level; `totalCents` sums the items' integer cents (C-5 — summed as
 * integer cents, never a float). A within-norm/cooldown invoice is NOT listed here
 * (documented simplicity choice: the statement lists exactly the proposed set —
 * simplicity beats completeness for v1).
 */
export interface DunningContext {
  level: DunningLevel;
  /** Broker/customer display name. */
  brokerName: string;
  /** The sending org's name (invoice header identity). */
  orgName: string;
  /** The open invoices this touch is about (one broker, one or more loads). */
  items: DunningLineItem[];
  /** Total billed across items, integer cents (sum of grossRateCents). */
  totalCents: number;
  /**
   * R3 broken-promise context (optional): set by run.ts ONLY when this broker made a
   * promise-to-pay that has now LAPSED (pausedUntil passed without payment) and we're
   * chasing again. When present, the render prepends ONE deterministic opening
   * sentence naming the promised date — a CODE-BUILT string, never LLM prose, and it
   * NEVER changes the ladder level (no level jumps from a broken promise). `promisedDate`
   * is the date the broker had committed to (as a YYYY-MM-DD string or Date).
   */
  brokenPromise?: BrokenPromiseContext;
}

/** The lapsed promise-to-pay context — just the date the broker had committed to. */
export interface BrokenPromiseContext {
  promisedDate: Date | string | null;
}

/**
 * The ONE deterministic broken-promise opening sentence (code-built, no LLM). Prepended
 * to the prose opening when a broker's promise-to-pay lapsed without payment. Names the
 * promised date via the same UTC date formatter every other template line uses.
 */
export function brokenPromiseOpening(ctx: BrokenPromiseContext): string {
  const when = formatDateUTC(ctx.promisedDate, { year: "numeric", month: "short", day: "numeric" });
  return `We had noted your payment commitment for ${when}; our records do not yet show payment.`;
}

/** A rendered message. For level 4 this is the INTERNAL call-note (never emailed). */
export interface DunningDraft {
  subject: string;
  body: string;
  /** True for level 4: an internal note for a human to act on, not a broker email. */
  internalOnly: boolean;
}

/**
 * The human-readable reference for one line: OUR invoice number if present, else
 * the load number (prod reality — numbered invoicing is unused, invoiceNumber is
 * NULL on every prod row), else the load id as a last resort. This is the exact
 * fallback the C-2 NULL-invoiceNumber pin in the tests exercises.
 */
export function lineRef(item: DunningLineItem): string {
  if (item.invoiceNumber && item.invoiceNumber.trim()) return `Invoice ${item.invoiceNumber.trim()}`;
  if (item.loadNumber && item.loadNumber.trim()) return `Load ${item.loadNumber.trim()}`;
  return `Load ${item.loadId}`;
}

/** One "• Load 123: $1,250.50, due Jul 1, 2026 (14 days past due)" line per item. */
function itemLine(item: DunningLineItem): string {
  const due = formatDateUTC(item.dueDate, { year: "numeric", month: "short", day: "numeric" });
  return `• ${lineRef(item)}: ${formatUSD(item.grossRateCents)}, due ${due} (${item.daysPastDue} day${item.daysPastDue === 1 ? "" : "s"} past due)`;
}

/**
 * The CANONICAL INVOICE TABLE + total — the SECURITY BOUNDARY of the safe-edit
 * feature (owner-approved). ALWAYS machine-rendered from the STORED context's integer
 * cents via money.ts; NEVER human-editable. Every rendered message — template default
 * OR a fully human-rewritten one — carries this exact block byte-for-byte, so owner
 * prose can never omit, reorder, or forge an amount. `totalLabel` varies the caption
 * ("Total outstanding" / "Total overdue") per level; the numbers do not.
 */
function canonicalTable(ctx: DunningContext, totalLabel: string): string {
  const lines = ctx.items.map(itemLine).join("\n");
  return `${lines}\n\n${totalLabel}: ${formatUSD(ctx.totalCents)}`;
}

/**
 * The three-part decomposition of a rendered message (safe-edit feature): a prose
 * OPENING, the CANONICAL TABLE (immutable, machine-rendered), and a prose CLOSING.
 * `subject` is the top line. Prose is the owner's to override; `table` never is.
 * `internalOnly` marks the level-4 call-note (never emailed).
 */
export interface DunningParts {
  subject: string;
  proseOpening: string;
  table: string;
  proseClosing: string;
  internalOnly: boolean;
}

/**
 * The FUTURE-LLM HOOK POINT (see file header). v1 identity: returns the
 * deterministic draft unchanged. A future rewrite passes `ctx` + `draft` to an LLM
 * that may reword prose ONLY — the interpolated numbers in `draft` stay canonical.
 * Kept sync + pure so v1 has zero runtime cost and every test pins the draft.
 */
export function polishDraft(_ctx: DunningContext, draft: DunningDraft): DunningDraft {
  return draft;
}

/** Level 1 — gentle nudge. Assumes the invoice may simply have been overlooked. */
function level1Parts(ctx: DunningContext): DunningParts {
  return {
    subject: `Payment reminder from ${ctx.orgName} — ${formatUSD(ctx.totalCents)} outstanding`,
    proseOpening:
      `Hello ${ctx.brokerName},\n\n` +
      `This is a friendly reminder that the following invoice${ctx.items.length === 1 ? " is" : "s are"} now past due:`,
    table: canonicalTable(ctx, "Total outstanding"),
    proseClosing:
      `If payment is already on its way, please disregard this note. Otherwise, ` +
      `we'd appreciate it if you could arrange payment at your earliest convenience.\n\n` +
      `Thank you,\n${ctx.orgName}`,
    internalOnly: false,
  };
}

/** Level 2 — firm reminder. The invoice is meaningfully past the broker's norm. */
function level2Parts(ctx: DunningContext): DunningParts {
  return {
    subject: `Second notice — ${formatUSD(ctx.totalCents)} past due to ${ctx.orgName}`,
    proseOpening:
      `Hello ${ctx.brokerName},\n\n` +
      `Our records show the following invoice${ctx.items.length === 1 ? "" : "s"} remain unpaid and ` +
      `${ctx.items.length === 1 ? "is" : "are"} now past due:`,
    table: canonicalTable(ctx, "Total outstanding"),
    proseClosing:
      `We have not yet received payment or a response. Please remit payment promptly, ` +
      `or reply to let us know when we can expect it.\n\n` +
      `Regards,\n${ctx.orgName}`,
    internalOnly: false,
  };
}

/** Level 3 — final notice. Last email before the account is escalated to a call. */
function level3Parts(ctx: DunningContext): DunningParts {
  return {
    subject: `FINAL NOTICE — ${formatUSD(ctx.totalCents)} overdue to ${ctx.orgName}`,
    proseOpening:
      `${ctx.brokerName},\n\n` +
      `This is a final notice regarding the following overdue invoice${ctx.items.length === 1 ? "" : "s"}:`,
    table: canonicalTable(ctx, "Total overdue"),
    proseClosing:
      `Despite prior reminders, this balance remains unpaid. Please remit payment ` +
      `immediately to avoid further collection action. If there is a dispute or an ` +
      `issue with this invoice, contact us right away so we can resolve it.\n\n` +
      `${ctx.orgName}`,
    internalOnly: false,
  };
}

/**
 * Level 4 — INTERNAL flag-for-a-call note. NOT emailed to the broker: the agent
 * stops auto-sending and asks a human to phone. The "subject" is a queue title; the
 * body is the call brief the owner reads. Prose overrides render into THIS note only
 * (the never-email branch keys off stored level BEFORE any render — see executor).
 */
function level4Parts(ctx: DunningContext): DunningParts {
  return {
    subject: `☎ Call ${ctx.brokerName} — ${formatUSD(ctx.totalCents)} overdue, emails exhausted`,
    proseOpening:
      `INTERNAL — a human should phone this broker (do NOT email).\n\n` +
      `Broker: ${ctx.brokerName}\n\n` +
      `Open invoice${ctx.items.length === 1 ? "" : "s"}:`,
    table: canonicalTable(ctx, "Total overdue"),
    proseClosing:
      `The email escalation ladder is exhausted (final notice already sent, or this ` +
      `is a repeat offender). Recommend a direct call to resolve payment.`,
    internalOnly: true,
  };
}

/**
 * Decompose the deterministic message for a level + context into its three parts
 * (prose opening / canonical table / prose closing) + subject. Throws on an out-of-
 * range level (a bad level is a programming error, not runtime data — surface it loud).
 */
export function renderDunningParts(ctx: DunningContext): DunningParts {
  const parts = renderLevelParts(ctx);
  // R3: prepend the deterministic broken-promise opening for an EMAIL level (1–3)
  // when the broker's promise-to-pay lapsed. Level 4 is an internal call-note (never
  // emailed) — a "we noted your commitment" line to the broker there is nonsensical,
  // so it's skipped. The line NEVER alters the level or the canonical table.
  if (ctx.brokenPromise && ctx.level !== 4) {
    return { ...parts, proseOpening: `${brokenPromiseOpening(ctx.brokenPromise)}\n\n${parts.proseOpening}` };
  }
  return parts;
}

/** The per-level parts before any R3 broken-promise decoration. */
function renderLevelParts(ctx: DunningContext): DunningParts {
  switch (ctx.level) {
    case 1:
      return level1Parts(ctx);
    case 2:
      return level2Parts(ctx);
    case 3:
      return level3Parts(ctx);
    case 4:
      return level4Parts(ctx);
    default:
      throw new Error(`renderDunningParts: unknown level ${ctx.level as number}`);
  }
}

/** Assemble the three parts into one body: opening, canonical table, closing. The
 *  table always sits between the prose — the immutable statement (owner-approved). */
function assembleBody(parts: Pick<DunningParts, "proseOpening" | "table" | "proseClosing">): string {
  return `${parts.proseOpening}\n\n${parts.table}\n\n${parts.proseClosing}`;
}

/**
 * Render the deterministic dunning message for a level + context. Runs the result
 * through polishDraft (v1 identity — the future-LLM seam). Money is formatted from
 * integer cents at this edge only.
 */
export function renderDunningTemplate(ctx: DunningContext): DunningDraft {
  const parts = renderDunningParts(ctx);
  const draft: DunningDraft = {
    subject: parts.subject,
    body: assembleBody(parts),
    internalOnly: parts.internalOnly,
  };
  return polishDraft(ctx, draft);
}

/**
 * The human-editable overrides an owner may supply on approve (safe-edit feature).
 * ALL optional, ALL prose/subject only — NEVER money, level, recipient, or the table.
 * An empty/whitespace-only string is treated as ABSENT (fall back to the template
 * part — C-5 lesson: never silently render an empty body section). `note` is the
 * legacy attributed-prose field, appended after the closing.
 */
export interface DunningOverrides {
  subjectOverride?: string;
  proseOpeningOverride?: string;
  proseClosingOverride?: string;
  note?: string;
}

/** A non-empty trimmed string, or undefined if the input is absent/blank. */
function presentOr(value: string | undefined): string | undefined {
  const t = value?.trim();
  return t ? t : undefined;
}

/**
 * Render the message with the owner's optional prose/subject overrides applied, the
 * CANONICAL TABLE always machine-rendered from the stored context (owner-approved
 * security boundary). A fully rewritten email STILL carries the exact statement table
 * and total. An empty-string override falls back to the template part (never a blank
 * section). The attributed note (if present) is appended after the closing. Used by
 * the executor on approve; deterministic + pure.
 */
export function renderDunningTemplateWithOverrides(ctx: DunningContext, overrides: DunningOverrides): DunningDraft {
  const parts = renderDunningParts(ctx);
  const subject = presentOr(overrides.subjectOverride) ?? parts.subject;
  const proseOpening = presentOr(overrides.proseOpeningOverride) ?? parts.proseOpening;
  const proseClosing = presentOr(overrides.proseClosingOverride) ?? parts.proseClosing;
  const note = presentOr(overrides.note);
  const base = assembleBody({ proseOpening, table: parts.table, proseClosing });
  const body = note ? `${base}\n\n— ${note}` : base;
  const draft: DunningDraft = { subject, body, internalOnly: parts.internalOnly };
  return polishDraft(ctx, draft);
}
