/**
 * Audit logging — the who-did-what trail (SOC2 CC6/CC7 evidence, and a real
 * debugging aid: "who changed load 42's status at 3am"). Every mutating route
 * calls logAction after the change succeeds.
 *
 * Two hard rules:
 *  - FAIL-OPEN: a logging failure must NEVER break the mutation it records.
 *    Everything here is wrapped so a DB hiccup on the audit write is swallowed.
 *  - NEVER store secret values. For settings/secret writes we record that the
 *    action happened + which key, never the value. maskSecrets scrubs any
 *    change payload before it is persisted.
 */
import { captureError } from "@/lib/observe";
import type { OrgSession } from "@/lib/require-auth";
import type { Prisma } from "@prisma/client";

const SECRET_KEY_RE = /(secret|token|password|api[_-]?key|client[_-]?secret|authorization)/i;

/** Recursively replace any secret-looking values with a redaction marker. A Date is a value, not
 *  a record: walking its (empty) own entries turned every audited date into `{}` — the
 *  2026-09-10 audit bookings recorded `after.paidDate: {}` (D-2026-0910-40). */
export function maskSecrets(value: unknown): unknown {
  if (value == null || typeof value !== "object") return value;
  if (value instanceof Date) return value;
  if (Array.isArray(value)) return value.map(maskSecrets);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SECRET_KEY_RE.test(k) ? "***redacted***" : maskSecrets(v);
  }
  return out;
}

export interface AuditInput {
  action: string; // "load.delete", "settings.write", ...
  entityType?: string;
  entityId?: string;
  changes?: { before?: unknown; after?: unknown } | Record<string, unknown>;
  route?: string;
  ip?: string;
  userAgent?: string;
}

/**
 * Build a MINIMAL {before,after} changes blob for a money-bearing mutation,
 * carrying ONLY the fields whose value actually changed (D2 money-edit audit).
 *
 * The prior loads-PUT audit recorded ONLY `{after:{status}}`, so a gross/pay/
 * paidAmount/invoiceStatus/driver reassignment left NO before/after trail — you
 * could see WHO touched load 42 but not that its rate went $2,000 → $200. This
 * closes that gap without bloating every audit row: pass the pre-update values
 * and the post-update values; keys that are byte-identical are dropped, so a
 * status-only PATCH still emits nothing here (the caller keeps its status-only
 * shape) and only a REAL money change produces a diff.
 *
 * Pure + total: no DB, no throws. Money values are the caller's integer CENTS
 * (already normalized via money.ts at the route boundary) — this helper only
 * DIFFS them, it never converts or rounds (that would duplicate money.ts). A
 * field absent from both sides contributes nothing; null is a real, comparable
 * value (e.g. driverId cleared to null, paidAmountCents cleared to null).
 *
 * Returns null when nothing money-bearing changed, so the caller can fall back
 * to its existing status-only shape (or `undefined`) rather than persisting an
 * empty {before:{},after:{}} row.
 */
export function moneyEditChanges(
  before: Record<string, unknown>,
  after: Record<string, unknown>
): { before: Record<string, unknown>; after: Record<string, unknown> } | null {
  const beforeDiff: Record<string, unknown> = {};
  const afterDiff: Record<string, unknown> = {};
  // Union of keys present on either side — a field newly set (absent→value) or
  // cleared (value→absent) is a change too, not just value→value.
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const k of keys) {
    const b = before[k];
    const a = after[k];
    // Structural compare (JSON) so null/number/string all compare by value and
    // an unchanged key is dropped. undefined on a side = "not part of this edit".
    if (JSON.stringify(b) === JSON.stringify(a)) continue;
    beforeDiff[k] = b ?? null;
    afterDiff[k] = a ?? null;
  }
  if (Object.keys(afterDiff).length === 0) return null;
  return { before: beforeDiff, after: afterDiff };
}

/**
 * A synthetic actor for a NON-human mutator (P1 audit-trail gaps): the QBO
 * read-back robot, a Telegram callback, the retention cron. `logAction` records
 * the passed actor's org + userId + email + role; AuditLog.userId is nullable
 * with NO user FK (only orgId is FK'd), so a marker string here is safe and lets
 * an accountant tell a robot/cron mutation from a human one. NEVER pass a token,
 * initData, or any secret as the label — only a stable system identifier and,
 * for a bot, the caller's Telegram user id (an id, never message content).
 *
 * @param orgId the tenant the action mutated (drives RLS + the audit row's org)
 * @param label a stable system identity, e.g. "qbo-sync", "telegram", "cron"
 * @param telegramUserId optional Telegram from-user id, linked into userId as
 *   "system:telegram:<id>" so a bot action ties back to the human who tapped —
 *   id only, and only when the source is a Telegram callback.
 */
export function systemActor(
  orgId: string,
  label: string,
  telegramUserId?: string | number
): OrgSession {
  const userId =
    telegramUserId != null ? `system:${label}:${telegramUserId}` : `system:${label}`;
  return { orgId, userId, email: `${label}@system.local`, role: "system" };
}

/**
 * The AuditLog row EVERY writer in this repo persists — the fail-open
 * `logAction` below and the fail-CLOSED `logActionCritical`
 * (`./audit-critical.ts`) alike.
 *
 * Extracted rather than duplicated (DEFECT_LOG C-17: "the fix lands in the
 * pure helper and never reaches the caller that consumes it" — here inverted:
 * two writers of the same row is two places a masking/field fix can land in
 * only one of). `maskSecrets` in particular is a security control, not
 * formatting: a second hand-copied row builder is how a critical-audit row
 * ends up storing the raw value that the fail-open one redacts.
 *
 * Deliberately NOT typed as `Prisma.AuditLogUncheckedCreateInput`: the two
 * call sites pass it straight into `tx.auditLog.create({ data })`, so Prisma
 * checks the shape at each call site, and importing the generated input type
 * here would add a generated-Prisma-type import to a module the fail-open
 * logger keeps light.
 */
export function buildAuditLogData(actor: OrgSession, input: AuditInput) {
  return {
    orgId: actor.orgId,
    userId: actor.userId,
    userEmail: actor.email,
    role: actor.role,
    action: input.action,
    entityType: input.entityType ?? null,
    entityId: input.entityId ?? null,
    changes: input.changes ? JSON.stringify(maskSecrets(input.changes)) : null,
    route: input.route ?? null,
    ip: input.ip ?? null,
    userAgent: input.userAgent ?? null,
  };
}

/**
 * Monotonic per-process suffix for savepoint names. PostgreSQL permits a
 * repeated savepoint name (the older one is shadowed until the newer is
 * released), so this is belt-and-braces for the several call paths that log
 * more than once inside a single transaction — it keeps the names in a crash
 * report distinguishable.
 */
let auditSavepointSeq = 0;

/**
 * Record an action. Pass the authorized OrgSession (gives org + actor + role).
 * Never throws — on failure it captures to Sentry and returns.
 *
 * AuditLog is RLS-governed (P3). `tx` is REQUIRED: the caller's withOrg client
 * carries the matching `app.current_org` GUC, and under the prod rls_app role
 * (NOBYPASSRLS) the insert policy needs it. Without it the write would be
 * rejected and — because this is fail-open — the audit row would silently
 * vanish (no error, but no SOC2 evidence either). Making it required lets the
 * compiler enforce what the comment used to only request.
 *
 * WHY THE SAVEPOINT (D-2026-0804-1, defect class C-7):
 * "Fail-open" cannot be implemented as try/catch when the failing statement
 * runs inside the CALLER'S transaction. A failed statement leaves the whole
 * PostgreSQL transaction in the aborted state; every later statement returns
 * 25P02, and the eventual COMMIT is answered with ROLLBACK **and no error**.
 * Prisma then resolves `$transaction` with the callback's return value. So the
 * old try/catch produced the exact inverse of its stated intent: instead of
 * "never break the caller's mutation", the caller's mutation was silently
 * DESTROYED while every layer above reported success.
 *
 * MEASURED, both at raw SQL and through prisma.$transaction: a money write
 * followed by a failing audit insert commits nothing, and `$transaction`
 * resolves with `{kind:"approved"}`. An operator saw Mark Paid succeed on an
 * invoice that was never booked. All 116 logAction call sites shared this,
 * because every one of them correctly passes its route's `tx`.
 *
 * SAVEPOINT is the mechanism that makes fail-open real: rolling back to it
 * discards ONLY the audit insert and returns the transaction to a usable
 * state, leaving the caller's writes intact and committable.
 *
 * This keeps audit fail-OPEN, which is the right default for the low-impact
 * majority of these call sites. It is deliberately NOT the fail-CLOSED
 * critical-audit contract the Needs Attention plan requires for money and
 * outbound effects (§9: "effect ledger and critical audit commit or roll back
 * together"). That writer NOW EXISTS as `logActionCritical` in
 * `./audit-critical.ts`; the Needs attention decision path uses it, and the
 * remaining money paths move to it as they are re-verified. This function
 * stays the right default for the low-impact majority.
 */
export async function logAction(
  actor: OrgSession,
  input: AuditInput,
  tx: Prisma.TransactionClient
): Promise<void> {
  // Identifier is built from a private counter, never from caller input, so it
  // cannot carry anything injectable into the raw statement.
  // A real Prisma TransactionClient ALWAYS exposes $executeRawUnsafe. A client
  // that does not is an in-memory test double, which has no transaction to
  // protect and therefore nothing a savepoint could rescue. Skipping the audit
  // there would silently delete coverage from every existing audit-trail test
  // (measured: 10 of them, across qbo/bill-sync, qbo/invoice-sync and invoice,
  // all asserting the row this function writes). So fall through to the plain
  // insert, which is exactly the semantics a fake store already has.
  const canSavepoint = typeof tx.$executeRawUnsafe === "function";

  const savepoint = `audit_sp_${(auditSavepointSeq = (auditSavepointSeq + 1) % 1_000_000)}`;
  let savepointHeld = false;
  if (canSavepoint) {
    try {
      await tx.$executeRawUnsafe(`SAVEPOINT ${savepoint}`);
      savepointHeld = true;
    } catch (e) {
      // A real client that cannot establish a savepoint means no protection. Do
      // NOT attempt the insert: a failure would abort the caller's transaction,
      // which is the defect this whole mechanism exists to prevent. Losing the
      // audit row is the lesser harm, and it is reported.
      captureError(e, {
        scope: "audit.logAction.savepoint",
        extra: { action: input.action },
      });
      return;
    }
  }

  try {
    await tx.auditLog.create({ data: buildAuditLogData(actor, input) });
    if (savepointHeld) {
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepoint}`);
      savepointHeld = false;
    }
  } catch (e) {
    // Fail-open: never break the caller's mutation because audit logging failed.
    captureError(e, { scope: "audit.logAction", extra: { action: input.action } });
    if (savepointHeld) {
      try {
        // Returns the transaction to the pre-insert state so the caller's work
        // remains committable. Without this the caller commits nothing.
        await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${savepoint}`);
      } catch (rollbackError) {
        // The transaction is unrecoverable (connection lost, or it was already
        // aborted by something else). Report it rather than pretend: the
        // caller's commit will now fail, which is the honest outcome.
        captureError(rollbackError, {
          scope: "audit.logAction.rollback",
          extra: { action: input.action },
        });
      }
    }
  }
}
