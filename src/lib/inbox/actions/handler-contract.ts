/**
 * WHAT A HANDLER IS — the four functions the executor calls, and nothing else.
 *
 * A handler never writes `InboxItem.state`, never writes an `InboxCommand`, and
 * never decides whether an item resolves. Contract §6: "**The executor is the
 * only writer of `state`**", and "there is no code path from *the handler
 * returned* to *the item is resolved*". A handler's whole job is:
 *
 *   exposure(item)                 → how much money is at stake (NULL ≠ 0)
 *   preconditions(tx, org, item)   → LIVE re-derive: fresh | stale | gone
 *   execute(ctx)                   → THE EFFECT
 *   observe(tx, org, item)         → what the DOMAIN says afterwards
 *
 * The split between `execute` and `observe` is the whole design. `observe` runs
 * in a **later transaction** than `execute` on the local lane, because reading
 * your own uncommitted write proves nothing (contract §5.1). A handler that
 * returned "done" from `execute` and had that believed would resurrect exactly
 * the failure this system exists to kill: a queue that closes cards on the basis
 * of a function having returned.
 *
 * TWO LANES, TWO EXECUTE SHAPES, discriminated on `effectClass`:
 *  - `local` — `execute` RECEIVES the transaction. Its write, the command
 *    receipt and the critical audit share ONE commit. Every money action lives
 *    here.
 *  - `remote` — `execute` receives NO transaction, because it crosses a boundary
 *    a transaction cannot cover (SMTP). It additionally declares `verifyOutcome`
 *    (a provider read-back, run outside every transaction) and may declare
 *    `recordOutcome` (rows written INSIDE the settle transaction, so a lost
 *    settle CAS rolls them back — `ar-agent/finalize.ts:196-205`'s
 *    `FinalizeLostRace` rule: events without a corresponding status flip are
 *    fabricated send history).
 *
 * SERVER-ONLY by construction (it takes a `Prisma.TransactionClient`), but this
 * module contains no runtime code — it is types plus one money guard, so it can
 * be imported from anywhere on the server without pulling a client in.
 */
import type { Prisma } from "@prisma/client";
import { MoneyError, type Cents } from "@/lib/money";
import type { InboxItemState } from "../contract";
import type {
  InboxItemRow,
} from "../command-rows";

// ---------------------------------------------------------------------------
// Actor
// ---------------------------------------------------------------------------

/** Server-derived identity, never built from request input. `channel` records
 *  WHICH CREDENTIAL acted, not merely which human (DEFECT_LOG C-19). */
export interface InboxActor {
  readonly orgId: string;
  readonly userId: string;
  readonly email: string;
  readonly role: string;
  readonly channel: "web" | "mcp" | "telegram" | "agent";
  readonly clientId: string | null;
  readonly grantId: string | null;
}

// ---------------------------------------------------------------------------
// Exposure (owner ruling D6)
// ---------------------------------------------------------------------------

/** `invoice | evidence | sum | estimate | none`, stored per item so a later
 *  change to what exposure MEANS is auditable rather than retroactive. */
export type InboxExposureBasis = "invoice" | "evidence" | "sum" | "estimate" | "none";

export interface InboxExposure {
  /** Integer cents, or **NULL meaning "no exposure is derivable"** — a finding
   *  to surface, NEVER 0 (DEFECT_LOG C-5). Writing 0 for unknown ranks the
   *  unknown as harmless. */
  readonly cents: Cents | null;
  readonly basis: InboxExposureBasis;
}

/**
 * The money boundary for every handler's `exposure()` (C-5).
 *
 * THROWS on garbage rather than coercing: a non-integer or non-finite cents
 * value is a corrupt row, and `?? 0` / `|| 0` at this boundary is precisely how
 * an unpriced item ends up ranked as harmless at the bottom of a money-ordered
 * queue. `null` passes through untouched, because "not derivable" is a real,
 * different fact from "zero".
 */
export function assertExposureCents(value: number | null | undefined, field: string): Cents | null {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value)) {
    throw new MoneyError(`${field} must be integer cents; got ${JSON.stringify(value)}`);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Preconditions
// ---------------------------------------------------------------------------

/**
 * The LIVE re-derive, run inside the effect transaction AFTER the CAS claim.
 *
 * Precedent: `src/lib/recon-agent/decide.ts` re-runs `computeMatchesInTx` in-tx
 * and expires the card on a mismatch rather than booking what the sweep would no
 * longer offer. The CAS proves the item's fingerprint has not changed; the
 * precondition proves the WORLD the fingerprint described has not changed.
 *
 *  - `fresh` — proceed.
 *  - `stale` — the subject moved. The executor EXPIRES the item in the same
 *    transaction and stores a `stale_content` rejection. No effect.
 *  - `gone`  — the subject no longer exists at all.
 */
export type InboxPreconditionOutcome = "fresh" | "stale" | "gone";

export interface InboxPreconditionResult {
  readonly outcome: InboxPreconditionOutcome;
  readonly reason: string;
}

// ---------------------------------------------------------------------------
// Effect + observation
// ---------------------------------------------------------------------------

/**
 * Flat scalar map — the `resultJson` contract is a summary, NOT an effect
 * ledger.
 *
 * TWO LAWS EVERY SUMMARY OBEYS, both enforced elsewhere so a handler author
 * cannot merely be trusted to remember them:
 *
 *  1. **≤ 8 KiB of UTF-8, flat scalars only** (`INBOX_RESULT_MAX_BYTES`). An
 *     oversized or nested summary is REFUSED at write time — never truncated,
 *     because a half-written JSON string is unparseable on replay. The refusal
 *     stores `resultTruncated: true`, and a truncated record leaves the recovery
 *     `observe()` blind, so ./reconcile.ts settles that item `ok_unverified`
 *     with a stated `driftReason` and raises it. A summary that does not fit is
 *     a bug in the handler.
 *  2. **No key may collide with the system fields** (`INBOX_RESERVED_RESULT_KEYS`).
 *     The system fields are written last and would silently win. Every handler
 *     therefore DECLARES `summaryKeys`, and `handlers/index.ts` refuses to build
 *     a registry containing a collision.
 */
export type InboxSummary = Record<string, string | number | boolean | null>;

/**
 * The keys a handler actually wrote that it never declared.
 *
 * The registry's load-time check can only compare DECLARATIONS; this is the
 * write-path half. On the LOCAL lane an undeclared key throws before the commit
 * (the receipt would otherwise describe an effect by fields nobody vetted for
 * collisions); on the REMOTE lane the send has already happened, so the extra
 * keys are stripped and reported rather than thrown over.
 */
export function undeclaredSummaryKeys(
  declared: readonly string[],
  summary: InboxSummary
): string[] {
  return Object.keys(summary).filter((k) => !declared.includes(k));
}

export interface InboxEffectResult {
  /** The DOMAIN-side receipt (a `Financials` id, a `DunningEvent` id): the proof
   *  the effect landed in a table that is not the command ledger. */
  readonly effectRef: string | null;
  /** A provider attempt id, on the remote lane. */
  readonly providerAttemptRef?: string | null;
  readonly summary: InboxSummary;
}

/**
 * THE DURABLE RECORD of an effect, as `observe()` receives it.
 *
 * On the live path it is built from the value `execute()` just returned; on the
 * recovery path ./reconcile.ts rebuilds it from `InboxCommand.resultJson` +
 * `effectRef`. Identical either way — which is why a handler cannot accidentally
 * write an observation that only works while the original process is alive.
 *
 * NOTE WHAT IS ABSENT: a clock. A handler that needs to compare an instant reads
 * it out of `summary` (the value its own effect wrote and committed), never from
 * a fresh `new Date()` — a second clock would disagree with the first by exactly
 * the transaction's duration and every read-back would report "unobserved".
 */
export interface InboxEffectRecord {
  readonly commandId: string;
  readonly effectRef: string | null;
  /** The flat scalar summary `execute()` returned, round-tripped through
   *  `InboxCommand.resultJson` on the recovery path. */
  readonly summary: InboxSummary;
}

/**
 * What the DOMAIN says after the effect committed. Read in a transaction of its
 * own, from the domain row — never from the handler's return value.
 */
export interface InboxObservation {
  /**
   * Did the observed domain state CONFIRM the intended change? `false` is not an
   * error: it means the effect committed and the read-back could not corroborate
   * it, which leaves the item OPEN and `Unverified` rather than resolved.
   */
  readonly changed: boolean;
  /**
   * The state the observation justifies. Honoured ONLY when `changed` is true —
   * the executor forces an unconfirmed observation back to the state the item
   * was claimed from, so `Resolved` is unreachable without a confirming read
   * (contract §6). `Processing` is refused outright: it would strand the item.
   */
  readonly itemState: InboxItemState;
  readonly outcomeCode: string;
  readonly outcomeRef: string | null;
  /** Stored verbatim on `InboxItem.observedState` — the evidence for the state
   *  that was written, so a later contradiction is a comparison rather than an
   *  argument. */
  readonly observedState: InboxSummary;
  readonly reason?: string;
}

// ---------------------------------------------------------------------------
// Handler shapes
// ---------------------------------------------------------------------------

export interface InboxHandlerBase<A> {
  readonly actionId: string;
  /** MUST equal the catalog entry's `effectClass`; `./handlers/index.ts`
   *  refuses to build a registry where the two disagree. */
  readonly effectClass: "local" | "remote";
  /**
   * EVERY key this handler's `execute()` may put in its summary — declared, not
   * inferred, because a function's output cannot be introspected at load time.
   *
   * `handlers/index.ts` refuses any handler that declares a key colliding with
   * `INBOX_RESERVED_RESULT_KEYS`; without the declaration the collision would be
   * a silent overwrite in the stored receipt. A handler whose `execute()` writes
   * a key it did not declare is caught by `summaryKeysAreDeclared()` on the
   * write path.
   */
  readonly summaryKeys: readonly string[];
  exposure(item: InboxItemRow): InboxExposure;
  preconditions(
    tx: Prisma.TransactionClient,
    orgId: string,
    item: InboxItemRow,
    args: A
  ): Promise<InboxPreconditionResult>;
  /**
   * The read-back, against a DURABLE record of the effect rather than against
   * in-process state.
   *
   * THIS SIGNATURE IS THE WHOLE REASON RECOVERY IS POSSIBLE. `observe()` runs in
   * a LATER transaction than the effect, and — after a process death — possibly
   * in a LATER PROCESS, driven by ./reconcile.ts from the stored command row.
   * Taking `(args, now)` would have forced a second, reconciler-only observation
   * path (the legacy `ReconcileEvidenceRef` shape), and two implementations of
   * "did it happen" drift. Taking the record instead means the live path and the
   * recovery path call the SAME function with the SAME inputs, one of which was
   * read back out of the database.
   */
  observe(
    tx: Prisma.TransactionClient,
    orgId: string,
    item: InboxItemRow,
    record: InboxEffectRecord
  ): Promise<InboxObservation>;
}

export interface InboxLocalExecuteContext<A> {
  /** THE SAME transaction that holds the claim, the command receipt and the
   *  critical audit. A throw here rolls ALL of it back. */
  readonly tx: Prisma.TransactionClient;
  readonly orgId: string;
  readonly item: InboxItemRow;
  readonly args: A;
  readonly actor: InboxActor;
  readonly commandId: string;
  /** Injected, never `new Date()` inside — one clock per action, and a test can
   *  pin it (the house rule `date-utils.ts` shares). */
  readonly now: Date;
}

export interface InboxRemoteExecuteContext<A> {
  readonly orgId: string;
  readonly item: InboxItemRow;
  readonly args: A;
  readonly actor: InboxActor;
  readonly commandId: string;
  readonly now: Date;
}

export interface InboxLocalHandler<A = unknown> extends InboxHandlerBase<A> {
  readonly effectClass: "local";
  execute(ctx: InboxLocalExecuteContext<A>): Promise<InboxEffectResult>;
}

export interface InboxRemoteHandler<A = unknown> extends InboxHandlerBase<A> {
  readonly effectClass: "remote";
  /** OUTSIDE every transaction: you cannot put an irreversible SMTP call inside
   *  one, which is the entire justification for this lane. */
  execute(ctx: InboxRemoteExecuteContext<A>): Promise<InboxEffectResult>;
  /** The provider read-back, also outside every transaction. */
  verifyOutcome(ctx: InboxRemoteExecuteContext<A> & { effect: InboxEffectResult }): Promise<InboxVerifiedOutcome>;
  /** Rows to write INSIDE the settle transaction (send history). They roll back
   *  with a lost settle CAS — an event without a corresponding status flip is
   *  fabricated history. */
  recordOutcome?(
    tx: Prisma.TransactionClient,
    ctx: InboxRemoteExecuteContext<A> & { effect: InboxEffectResult; verified: InboxVerifiedOutcome }
  ): Promise<void>;
}

/** The remote lane's read-back vocabulary. `unknown` is a first-class answer and
 *  the ONLY honest one when a provider cannot say. */
export const INBOX_VERIFIED_OUTCOMES = ["sent", "failed", "skipped", "unknown"] as const;
export type InboxVerifiedOutcome = (typeof INBOX_VERIFIED_OUTCOMES)[number];

export function isInboxVerifiedOutcome(value: unknown): value is InboxVerifiedOutcome {
  return (
    typeof value === "string" && (INBOX_VERIFIED_OUTCOMES as readonly string[]).includes(value)
  );
}

export type InboxHandler<A = unknown> = InboxLocalHandler<A> | InboxRemoteHandler<A>;
