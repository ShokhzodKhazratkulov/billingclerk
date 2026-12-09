/**
 * The fail-CLOSED critical audit writer.
 *
 * `./audit.ts`'s `logAction` is fail-OPEN by design and by savepoint: a failed
 * audit insert is rolled back to a savepoint and swallowed so the caller's
 * mutation still commits. That is the correct default for the low-impact
 * majority of the ~116 call sites.
 *
 * It is the WRONG default for a high-impact effect. Plan
 * (docs/NEEDS_ATTENTION_AGENT_IMPLEMENTATION_PLAN.md) §9: "High-impact paths
 * require fail-closed critical audit inside the transaction... a missing
 * critical audit write cannot accompany a successful financial or outbound
 * result", and "`critical-audit.ts` is a throwing writer. For a local
 * financial mutation, effect ledger and critical audit commit or roll back
 * together." Phase 4's hard gate restates it twice: "no success without
 * verified outcome and critical audit" and "audit failure rolls back local
 * money or records external ambiguity as `Unknown`."
 *
 * SO THIS WRITER HAS NO SAVEPOINT, ON PURPOSE. The savepoint in `logAction`
 * exists precisely to keep a failed insert from aborting the caller's
 * PostgreSQL transaction; omitting it here is what makes the failure
 * contagious, which is the entire contract. A failed insert leaves the
 * caller's transaction in the aborted state (25P02) AND this function
 * rethrows, so the caller cannot accidentally commit a half-audited effect
 * even if it catches. Both halves matter: without the rethrow, a caller that
 * ignored the return value would keep running statements against an already
 * poisoned transaction and get a bare `ROLLBACK`-on-COMMIT with no error
 * (D-2026-0804-1, defect class C-7 — the exact silent-data-loss shape the
 * savepoint was added to `logAction` to fix).
 *
 * WHAT IT CANNOT DO. It cannot un-send an email or un-call a provider. For an
 * external effect that may already have happened, plan §9 is explicit that an
 * audit failure "cannot roll the provider back: the provider attempt is
 * durably retained as `Unknown`, the queue shows reconciliation required, and
 * no success response or automatic retry is allowed." Rolling this
 * transaction back is therefore correct EVEN for an external effect — it
 * simply must land the command as `Unknown`/still-`Processing` for
 * reconciliation rather than as success. `./needs-attention/execute-command.ts`
 * is the caller that implements that.
 *
 * The row itself is byte-identical to `logAction`'s: both build it with
 * `buildAuditLogData` from `./audit.ts`, so `maskSecrets` redaction can never
 * apply to one writer and not the other (C-17).
 */
import { captureError } from "@/lib/observe";
import { buildAuditLogData, type AuditInput } from "@/lib/audit";
import type { OrgSession } from "@/lib/require-auth";
import type { Prisma } from "@prisma/client";

/**
 * Thrown when the critical audit row could not be written. Carries the
 * originating error as `cause` so a caller's error handler can still see the
 * database's own message, and names the action so a Sentry/log reader can tell
 * WHICH effect lost its receipt.
 *
 * A distinct class (not a bare `Error`) so a caller can branch: a critical
 * audit failure is an integrity fault to be surfaced, never a domain refusal
 * to be mapped onto a friendly 4xx.
 */
export class CriticalAuditError extends Error {
  readonly action: string;
  constructor(action: string, cause: unknown) {
    super(`critical audit write failed for action "${action}"`);
    this.name = "CriticalAuditError";
    this.action = action;
    this.cause = cause;
  }
}

/**
 * Write an audit row that the caller's transaction cannot survive losing.
 *
 * Same signature and same row shape as `logAction` (`./audit.ts`), same
 * REQUIRED `tx` for the same RLS reason — AuditLog is RLS-governed, so the
 * insert needs the caller's `withOrg` client carrying `app.current_org`.
 * The ONLY difference is the failure contract: this one throws
 * `CriticalAuditError`, and does not attempt any savepoint recovery, so the
 * caller's transaction aborts with it.
 *
 * @throws {CriticalAuditError} if the audit row could not be written.
 */
export async function logActionCritical(
  actor: OrgSession,
  input: AuditInput,
  tx: Prisma.TransactionClient
): Promise<void> {
  try {
    await tx.auditLog.create({ data: buildAuditLogData(actor, input) });
  } catch (e) {
    // Reported AND rethrown. `logAction` reports instead of throwing; here the
    // report is only so the underlying database error is not lost behind the
    // wrapper, never a substitute for failing the caller.
    captureError(e, { scope: "audit.logActionCritical", extra: { action: input.action } });
    throw new CriticalAuditError(input.action, e);
  }
}
