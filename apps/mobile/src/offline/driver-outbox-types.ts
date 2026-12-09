/**
 * The durable SHAPES of the driver command outbox.
 *
 * ZERO server imports and zero runtime imports (C-8): types only, so every
 * module in the app may read this one — including the pure contract that the
 * node test suite asserts and the `.tsx` screens that draw the result.
 *
 * WHY A THIRD STORE. Two durable stores already exist and neither fits:
 *
 * - `inspection/store.ts` is keyed by SESSION (`loadId:vehicleId:phase`). Every
 *   selector it owns takes a session — `listSessionCommands`,
 *   `nextEligibleCommand(session, commands)`, `ensureCommand(store, session,…)`
 *   — and `OfflineCommand.sessionKey` is non-nullable. A workflow command has no
 *   vehicle and no phase, so it would have to travel under a fabricated session
 *   key, and `offlineLoadSummaries` resolves `store.sessions[command.sessionKey]`
 *   and SKIPS a command whose session is missing. Its own comment also pins the
 *   document at `version: 2` and says `readStoreUnsafe` throws on anything else.
 * - `offline/operations-outbox.ts` is scoped to (user, org) and has two statuses,
 *   no backoff, no refusal classification and no dependency ordering. Reaching
 *   the A5 behaviour from there means replacing it, not extending it.
 *
 * So this is a SIBLING that copies the inspection store's proven mechanics — one
 * serialized writer, `requestId` minted at enqueue and never regenerated, the
 * same six-status vocabulary, the same backoff — and keys them by LOAD, which is
 * the grain these commands actually have.
 */
import type { DriverWorkflowCommand } from '@billingclerk/shared/mobile/workflow-contract';
import type { OfflineCommandStatus } from '@/inspection/store-types';

/**
 * The same six statuses the inspection outbox uses, imported rather than
 * restated.
 *
 * Restating them is how two queues end up disagreeing about what
 * `needs_attention` means, and the driver reads ONE banner fed by both.
 */
export type DriverIntentStatus = OfflineCommandStatus;

export type DriverIntentKind =
  | 'workflow'
  | 'cod-report'
  | 'expense-claim'
  | 'vehicle-missing'
  | 'delay-report';

/**
 * A workflow command's intent.
 *
 * `location` is captured at ENQUEUE, not at send. That is the whole difference
 * between an arrival coordinate and a fabricated one: the driver taps "Arrived"
 * standing at the gate, and the drain may not run until the phone finds signal
 * two hours and forty miles later. `sendWorkflowCommand` asked iOS for a fix at
 * SEND time, which was correct only because send was synchronous with the tap.
 */
export interface WorkflowIntentPayload {
  workflowCapability?: "driver-workflow-v2";
  command: DriverWorkflowCommand;
  /** The VIN the driver actually typed. Dies with the process today. */
  vin: string | null;
  vehicleId: string | null;
  /** Whether a fix was WANTED, kept beside the fix so a null reads honestly:
   *  "asked and got nothing" is not "never asked". */
  captureLocation: boolean;
  location: { lat: number; lng: number; accuracy: number | null } | null;
}

/**
 * A COD field report's intent.
 *
 * `amountCents` is integer cents, validated at the EDGE by the screen's own
 * money authority before it is ever written here (C-5). Nothing downstream
 * re-parses a driver-typed string: the number stored here is the number sent.
 */
export interface CodReportIntentPayload {
  collectionStage?: "Pickup" | "Delivery";
  expectedDueCents?: number;
  paymentInstrument?: "cash" | "cashiers_check" | "check" | "other";
  paymentReference?: string;
  collectedAt?: string;

  amountCents: number;
  outcome: string;
  /** `YYYY-MM-DD`, day-grain UTC — never a local-timezone Date. */
  collectedOn: string;
  note: string | null;
  /** Exact Trip delivery authority, or null for explicitly Direct work. */
  tripScope: {
    tripId: string;
    stopId: string;
    movementId: string;
  } | null;
}

export interface ExpenseClaimIntentPayload {
  category: string;
  amountCents: number;
  incurredOn: string;
  note: string | null;
}

export interface VehicleMissingIntentPayload {
  vehicleId: string;
  summary: string;
}

export interface DelayReportIntentPayload {
  reason: string | null;
}

export type DriverIntentPayload =
  | { kind: 'workflow'; value: WorkflowIntentPayload }
  | { kind: 'cod-report'; value: CodReportIntentPayload }
  | { kind: 'expense-claim'; value: ExpenseClaimIntentPayload }
  | { kind: 'vehicle-missing'; value: VehicleMissingIntentPayload }
  | { kind: 'delay-report'; value: DelayReportIntentPayload };

export interface DriverIntent {
  /** Store key. Unique per generation, so an amendment is a new row. */
  id: string;
  /**
   * Identity ACROSS generations: `${loadId}:${kind}:${entityKey}`.
   *
   * This is what makes "an arrive already queued must not enqueue twice" a
   * lookup rather than a scan for a matching payload — two taps of the same
   * button produce the same dedupe key and therefore one intent, one requestId,
   * one row in the server's ledger.
   */
  dedupeKey: string;
  /** Null only for an expense claim filed with no trip context. */
  loadId: string | null;
  kind: DriverIntentKind;
  payload: DriverIntentPayload;
  /**
   * Minted ONCE, at enqueue, and never regenerated for the life of this row.
   *
   * The server's ledgers are keyed on it, so regenerating it on retry is the
   * defect that turns a lost response into a double write. An amendment gets a
   * NEW intent with a new requestId instead — see `supersededAt`.
   */
  requestId: string;
  status: DriverIntentStatus;
  attempts: number;
  nextAttemptAt: string | null;
  errorCode: string | null;
  error: string | null;
  /** The server's machine-readable refusal discriminant, or null. */
  reason: string | null;
  /** The structured refusal payload (`actualState`, `missingAngles`, …). */
  detail: unknown;
  /** CONSECUTIVE refusals, never lifetime attempts. See the ceiling in
   *  `inspection/sync-contract.ts` for why the two must not be conflated. */
  refusalAttempts: number;
  blockedAuthenticationKey: string | null;
  /** WHO was signed in when the 401 landed, so a DIFFERENT driver signing in on
   *  the same phone cannot revive it. Null on rows written before this column
   *  existed — `shouldResumeBlockedRow` documents why that stays resumable. */
  blockedUserId: string | null;
  /**
   * Set when a later generation replaced this intent. A superseded row is never
   * sent again and never counted.
   *
   * It exists for one specific money defect: a COD report whose response was
   * lost (`attempts > 0`, so it MAY have committed) and which the driver then
   * amends. Re-sending the original under its own requestId after the amendment
   * landed would re-apply the stale amount over the correction, because
   * `CodCollection` is upsert-shaped on `(orgId, loadId)`. Retiring it is what
   * makes the amendment the last word.
   */
  supersededAt: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface DriverOutbox {
  version: 1;
  intents: Record<string, DriverIntent>;
}
