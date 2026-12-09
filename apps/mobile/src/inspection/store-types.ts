/**
 * The durable shapes: what a session, an item of evidence, a condition mark and
 * an offline command ARE on disk.
 *
 * Split out of `store.ts` at the 600-line ratchet, by subject rather than by
 * size: this file is the schema, `store.ts` is the operations over it. Every
 * one of these types is re-exported from `store.ts`, so nothing that imports
 * them had to change and the split is a pure move.
 *
 * PERSISTED SHAPES. A value in these unions is written to a real device. The
 * enums in particular are not free to rename or reorder — see the warnings on
 * `OfflineCommandStatus` and `OfflineCommandKind` below, which are the two that
 * have already cost this project.
 */
import type {
  DamageCode,
  FrameViewValue,
} from '@billingclerk/shared/inspection-shared';
import type { MobileInspectionCreateInput } from '@billingclerk/shared/mobile/inspection-scope-contract';
import type { StopFeedbackAnswer } from '@billingclerk/shared/mobile/stop-feedback-contract';

export type InspectionPhase = 'Pickup' | 'Delivery';
export type InspectionTripScope = NonNullable<
  MobileInspectionCreateInput['tripScope']
>;
export type QueueStatus = 'queued' | 'syncing' | 'done' | 'failed' | 'blocked';
export type SignatureRole = 'consignor' | 'driver' | 'consignee';
export type InspectionCondition = 'Dark' | 'Snow' | 'Rain' | 'DirtyVehicle';
/**
 * `needs_attention` is a refusal the SERVER named and that CAN clear — the other
 * vehicle gets signed, dispatch revokes a waiver, the missing angle uploads. It
 * keeps a future `nextAttemptAt` on the normal backoff curve, so it self-heals
 * with no driver action, and it is surfaced with its reason so the driver can
 * act if they are the one who has to.
 *
 * Three near-identical names live in this repo and they mean different things:
 * this one (underscore) is an outbox command status; `'needs-attention'`
 * (hyphen, `pti/use-pti-draft.ts`) is a driver-facing PTI submission state; and
 * `src/lib/needs-attention/**` is the server-side TMS agent queue. They are not
 * related.
 *
 * DOWNGRADE HAZARD: this value is persisted verbatim and re-read with no
 * whitelist. A binary older than this build matches it in neither the eligible
 * filter nor `claimCommand`'s refusal, so the command becomes invisible rather
 * than blocked. Rolling back past this build is not free.
 */
export type OfflineCommandStatus =
  | 'queued'
  | 'syncing'
  | 'retryable'
  | 'needs_attention'
  | 'blocked'
  | 'done';
/**
 * The driver-facing word is "condition", but the durable command kind stays
 * `upload-damage`. Installed devices hold queued commands under that value and
 * renaming a persisted enum is exactly what strands them; reusing it also means
 * every existing branch — commandPriority, the uploadsDone barrier, the 404
 * refresh allowlist, both re-ensure loops, recoverInterruptedCommands — already
 * covers condition marks with no new touch point to forget.
 */
export type OfflineCommandKind =
  | 'mint-token'
  | 'upload-evidence'
  | 'upload-damage'
  | 'delete-damage'
  | 'save-fields'
  | 'sign-inspection'
  | 'submit-feedback'
  | 'confirm-workflow';

export interface StopFeedbackState {
  answer: StopFeedbackAnswer | null;
  notes: string | null;
  dismissedAt: string | null;
  submittedAt: string | null;
}

export interface QueuedEvidence {
  id: string;
  angle: string | null;
  localUri: string;
  status: QueueStatus;
  attempts: number;
  remoteId: string | null;
  error: string | null;
  /** Content digest of the durable copy, used to refuse a byte-identical
   *  recapture of a required slot. Null on records written before integrity
   *  checking existed; those simply never match, which is the safe direction.
   *  READ ONLY AT ENQUEUE, by `classifyEvidence`, as the comparand for a NEW
   *  capture — nothing reads it after the command is queued. */
  digest: string | null;
  /** Byte length of the durable copy. Written at enqueue and rewritten by
   *  `requeueOversizedEvidenceUpload` — together with `localUri` and `digest`,
   *  in the same mutation — when the 413 heal re-encodes an oversized photo
   *  into a sibling file. The heal never overwrites the file this record
   *  addresses, so the triple always describes the bytes actually at
   *  `localUri`. */
  bytes: number;
  /** The LOCAL QueuedDamage.id this shot is a close-up of (§7). Null for every
   *  required-angle photo and every free capture — a close-up is the only photo
   *  that carries it, and it is the single authority for the association (the
   *  mark does not keep a parallel list that could drift). */
  conditionMarkId: string | null;
}

/**
 * A condition mark. `id` is stable for the life of the mark: editing one keeps
 * this id and re-mints only its outbox command, so a close-up pointing here is
 * never orphaned. A new id would silently break `QueuedEvidence.conditionMarkId`
 * and leave the close-up's command permanently ineligible, which stalls the
 * uploadsDone barrier and makes the whole inspection unsignable with no error
 * anywhere.
 */
export interface QueuedDamage {
  id: string;
  code: DamageCode;
  /** Generated body-area label, driver-overridable. Free text server-side. */
  area: string | null;
  note: string | null;
  /** Frame marker: all three travel together or none of them do. */
  view: FrameViewValue | null;
  x: number | null;
  y: number | null;
  /** LOCAL QueuedEvidence.id of the context photo this mark sits on. */
  anchorEvidenceId: string | null;
  /** Tombstone. A mark whose upload was already ATTEMPTED cannot simply be
   *  dropped: its outcome is unknown until the command settles, and its server
   *  id is only readable from this row. It stays here, hidden from every count
   *  and list, until its `delete-damage` lands. */
  removedAt: string | null;
  status: QueueStatus;
  attempts: number;
  remoteId: string | null;
  error: string | null;
}

export interface DurableInspectionSession {
  key: string;
  loadId: string;
  vehicleId: string | null;
  phase: InspectionPhase;
  /** Exact Trip execution owner. Null means legacy/direct Load workflow. */
  tripScope: InspectionTripScope | null;
  token: string | null;
  inspectionId: string | null;
  signerName: string | null;
  odometer: number | null;
  conditions: InspectionCondition[];
  comments: string | null;
  signatures: Partial<Record<SignatureRole, string>>;
  /**
   * Where the signature was taken — and, additively, WHEN that fix was taken
   * and how accurate the device said it was.
   *
   * `capturedAt` is not the signature time. The OS hands back a last-known
   * position, so the two can be far apart; a coordinate printed without it
   * reads as "here, now" whatever its real age. Both new fields are nullable:
   * a session written before this build has a coordinate whose provenance is
   * genuinely unknown, and NULL says exactly that.
   */
  signatureLocation: {
    lat: number;
    lng: number;
    capturedAt?: string | null;
    accuracyMeters?: number | null;
  } | null;
  evidence: QueuedEvidence[];
  damages: QueuedDamage[];
  damageCount: number;
  finishQueuedAt: string | null;
  signedAt: string | null;
  workflowConfirmedAt: string | null;
  completedAt: string | null;
  /**
   * When the driver asserted the whole STOP is closed out — every vehicle on the
   * manifest accounted for — as opposed to this one vehicle being signed.
   *
   * Until it is set, this session's `confirm-workflow` is SKIPPED by the
   * eligibility selector rather than sent. That is the difference between the
   * old behaviour and the new one: previously every vehicle's confirm raced the
   * gate, the losers were refused, and the driver watched a healthy load turn
   * red. Now nothing is sent until the stop is actually closed.
   *
   * Additive and nullable, and the store version stays 2 — `readStoreUnsafe`
   * throws on any other version, so a bump bricks every installed device. Its
   * back-fill is a one-time marked migration, NOT a default in
   * `normalizeSession`; see `STOP_ASSERTION_BACKFILL` in `store.ts`.
   */
  stopAssertedAt: string | null;
  /**
   * When the driver AFFIRMATIVELY reported no damage for this phase.
   *
   * The owner's question was "how do you know if it is a clean car or not, if
   * the driver ignores it and passes by without marking the damages — who is
   * gonna pay for claims?" A genuinely clean vehicle and a vehicle nobody
   * looked at were byte-identical on the record; this is the field that
   * separates them, and it is what the bill of lading prints.
   *
   * Cleared to null the moment a condition mark is added: a mark and a clean
   * claim cannot both be true, and the driver must state what the truth now is.
   *
   * It is NOT in `DRIVER_EDITABLE_FIELDS`. That list is local drafts; this is an
   * ACK-bearing fact that rides `sign-inspection`, because `save-fields` is
   * fire-once and any attestation written or cleared after it lands would be
   * permanently un-sendable.
   *
   * Additive and nullable, and the store version stays 2 — `readStoreUnsafe`
   * throws on any other version, so a bump bricks every installed device. Its
   * default lives in `normalizeSession` as a bare `?? null`: absent means "not
   * attested", which is the truth about every pre-upgrade session, and there is
   * no back-fill because inventing one would fabricate the exact legal record
   * this work exists to prevent.
   */
  conditionNoDamageAt: string | null;
  feedback: StopFeedbackState;
  updatedAt: string;
}

export interface OfflineCommand {
  id: string;
  sessionKey: string;
  kind: OfflineCommandKind;
  entityId: string | null;
  requestId: string;
  status: OfflineCommandStatus;
  attempts: number;
  nextAttemptAt: string | null;
  errorCode: string | null;
  error: string | null;
  blockedAuthenticationKey: string | null;
  /** WHO was signed in when the 401 landed, so a DIFFERENT driver signing in on
   *  the same phone cannot revive it. Null on rows written before this column
   *  existed — `shouldResumeBlockedRow` documents why that stays resumable. */
  blockedUserId: string | null;
  /** The server's machine-readable refusal discriminant for the LAST attempt,
   *  or null. Cleared on claim and on success — a stale reason beside a fresh
   *  network error is a lie the UI would print. */
  reason: string | null;
  /** The structured refusal payload (missingAngles, actualState, …), verbatim. */
  detail: unknown;
  /**
   * CONSECUTIVE server refusals, which is a different number from `attempts`.
   *
   * `attempts` counts every claim — radio flaps, 429s, server incidents — and
   * `clearRefusalBackoff` deliberately never resets it. Metering the refusal
   * ceiling on that number means a refusal can arrive already terminal because
   * the driver spent the budget somewhere else entirely, which quietly restores
   * the very bug this work removes. Reset to 0 the moment the command succeeds
   * or fails for any non-refusal reason.
   */
  refusalAttempts: number;
  /** Stamped the moment `resumeRefusedWorkflowCommands` re-queues this command,
   *  making that recovery exactly-once PER COMMAND and durable across relaunch.
   *  A process-lifetime flag is not enough: sync runs on mount, on every
   *  foreground, on every network flip and on every retry tick, so a refusal
   *  that is in fact permanent would be re-queued and re-refused forever. */
  refusalResumedAt: string | null;
  /** Stamped when a sibling's confirm already advanced the load, so this one
   *  was retired unsent. A marker, NOT a new `OfflineCommandStatus` member:
   *  that union is persisted and an older build would fall through the
   *  exhaustive switch below. Status stays `done`; see
   *  `retireSupersededConfirms`. */
  supersededAt: string | null;
  /**
   * The legal name this command was MINTED with. `sign-inspection` only.
   *
   * D-2026-0909-9: the sign command read the signer's name off the on-disk
   * session at SEND time — minutes, and one concurrent writer, after the driver
   * typed it — and a delivery reached the server as `consigneeName: "T"` while
   * the phone still displayed "Test Consignee". The name on a bill of lading is
   * a fact stated at signing, so it travels WITH the command that carries the
   * signature instead of being looked up again afterwards.
   *
   * Additive and nullable, and the store version stays 2 — `readStoreUnsafe`
   * throws on any other version, so a bump bricks every installed device. Null
   * on a command queued by an older build, and `signInspection` falls back to
   * the session for those, which is exactly what they meant.
   */
  signerName: string | null;
  resultId: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface DurableStore {
  version: 2;
  sessions: Record<string, DurableInspectionSession>;
  commands: Record<string, OfflineCommand>;
  /**
   * One-time data migrations already applied to THIS device's store, by name.
   *
   * Deliberately not a version bump: `readStoreUnsafe` throws on any version
   * other than 2, so bumping bricks every installed device. A marker list lets
   * a back-fill run exactly once without touching the version, and lets the
   * next one be added without re-running this one.
   */
  migrations: string[];
}
