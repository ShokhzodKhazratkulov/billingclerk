import { commandRequestId } from './pti-command-request-id';
import Storage from 'expo-sqlite/kv-store';
import {
  actorScopedKey,
  adoptUnscopedDocument,
  requireActorScope,
} from '@/lib/actor-scope';
import type {
  PtiAnswers,
  PtiPriorReviewRecord,
  PtiType,
  PtiZoneTiming,
} from './pti-domain';

/**
 * Durable PTI storage. Mirrors `inspection/store.ts` 1:1: a single kv-store
 * blob holding drafts plus an offline command queue, mutations serialized
 * through one promise chain so a relaunch mid-write can never interleave two
 * writers. See that module for the rationale — the shape is deliberately the
 * same so both offline stacks are one gate, not two to remember.
 */

export type PtiPhotoStatus = 'queued' | 'syncing' | 'done' | 'failed' | 'blocked';
/**
 * `cancelled` is the TERMINAL-BY-DECISION status, and it is not the same thing
 * as `blocked`. `blocked` means "the server refused and nothing local can fix
 * it" — the row is still the driver's unsent work, so it still blocks sign-out
 * and still shows in the backlog. `cancelled` means "this command can never be
 * accepted and we have decided to stop trying": its draft's shift day has aged
 * out of the server's accepted window, or the server already holds the row this
 * command would have created. A cancelled command is not unsent work; counting
 * it would wedge sign-out forever on a request that must never be sent again
 * (C-72).
 */
export type PtiCommandStatus =
  | 'queued'
  | 'syncing'
  | 'retryable'
  | 'blocked'
  | 'done'
  | 'cancelled';
export type PtiCommandKind = 'submit-inspection' | 'upload-photo';

/** Nothing will ever run this command again, by success or by decision. */
export function isTerminalPtiCommand(status: PtiCommandStatus): boolean {
  return status === 'done' || status === 'cancelled';
}

/** Work the driver has not delivered yet — what sign-out and the backlog count. */
export function isUnsentPtiCommand(status: PtiCommandStatus): boolean {
  return !isTerminalPtiCommand(status);
}

export interface PtiQueuedPhoto {
  id: string;
  sectionKey: string;
  itemKey: string;
  localUri: string;
  status: PtiPhotoStatus;
  attempts: number;
  remoteId: string | null;
  error: string | null;
}

export interface PtiDraft {
  /** Driver chose to retain a definitively refused duplicate without retrying it. Never garbage-collected. */
  occurrenceConflictResolvedAt?: string;
  reportContext?: import('@billingclerk/shared/pti-policy-contract').PtiReportContext;
  locationEvidence?: import('@billingclerk/shared/pti-policy-contract').PtiLocationEvidence;
  clientSignedAt?: string;
  evidenceDirectoryKey?: string;
  key: string;
  type: PtiType;
  templateId: string;
  clientMutationId: string;
  startedAt: string;
  /** Set when the driver queues the signed attestation. Server acknowledgement
   * is represented separately by the submit command's `done` status. */
  completedAt: string | null;
  /**
   * When this draft stopped being the driver's live inspection — ABSENT (null,
   * and absent entirely on drafts written by older builds) until then.
   *
   * Retirement, not deletion, is the release: the submit is acknowledged (or
   * can never be accepted) so the driver must be free to start the next
   * inspection immediately, while the row itself has to survive because its
   * queued `upload-photo` commands still need `inspectionId` and the on-disk
   * file paths that only live here. `activeDraft`/`loadDraftByKey` stop
   * returning it; `pendingDraftKeys` and `loadDraftForSync` keep seeing it
   * until every command is terminal, at which point
   * `discardDraftIfFullySynced` deletes draft, commands and evidence.
   */
  retiredAt: string | null;
  /**
   * Set ONLY when a draft was retired because it can never be filed — its
   * shift day left the server's accepted window (49 CFR 396.11, `pti-day.ts`)
   * while the submit was still refused. Null for every other retirement.
   *
   * It is the difference between "the server has this" and "nobody has this".
   * A signed DVIR with its signature, photos and answers that the server never
   * received is EVIDENCE, and the reconcile must not quietly delete it: the row
   * is kept, the driver is told, and only the driver's own "Discard and start
   * over" removes it (F1 of the adversarial review on this change).
   */
  unfiledAt: string | null;
  truckId: string | null;
  trailerId: string | null;
  tripId: string | null;
  equipmentLabel: string | null;
  shiftDate: string | null;
  timeZone: string | null;
  odometer: number | null;
  answers: PtiAnswers;
  /**
   * The 396.13(b) prior-report certification, when the gate was shown. Null on
   * every draft written before the gate existed and on every rig whose last
   * report was clean — `normalizeDraft` backfills it, because `undefined` here
   * would be serialized away and read back as "field missing" rather than
   * "no review happened".
   */
  priorReview: PtiPriorReviewRecord | null;
  /** Per-zone stamps for the walk (spec §2). Telemetry, never a gate. */
  zoneTimings: PtiZoneTiming[];
  photos: PtiQueuedPhoto[];
  signatureUri: string | null;
  lat: number | null;
  lng: number | null;
  inspectionId: string | null;
  updatedAt: string;
}

export interface PtiCommand {
  id: string;
  draftKey: string;
  kind: PtiCommandKind;
  entityId: string | null;
  requestId: string;
  status: PtiCommandStatus;
  attempts: number;
  nextAttemptAt: string | null;
  errorCode: string | null;
  error: string | null;
  /** WHICH session took the 401, so the auth sweep can tell "a new session is
   *  signed in" from "re-queueing under the key that just refused". Mirrors
   *  `OfflineCommand`'s two columns exactly — `shouldResumeBlockedRow` is
   *  shared, so the shape it reads has to be. */
  blockedAuthenticationKey: string | null;
  /** WHO was signed in when the 401 landed. */
  blockedUserId: string | null;
  resultId: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

/**
 * The one fact that SURVIVES a draft's own deletion: when this type's
 * inspection was last acknowledged by the server. Written once, at the moment
 * `retirePtiDraft` retires a draft for reason `'submit-acknowledged'`
 * (`pti-lifecycle.ts`), and read by the success screen so it can still say
 * "Logged on the server" after `discardDraftIfFullySynced` — the launch
 * sweep, or the driver's own Done — has collected the draft it was about.
 * Without this the screen's only two answers once the draft is gone were
 * "loading" and "nothing here", and the second one is a LIE in the seconds
 * right after an acknowledged submit (D-2026-0909-10).
 */
export interface PtiLastAcknowledged {
  acknowledgedAt: string;
}

export interface PtiStore {
  version: 2;
  drafts: Record<string, PtiDraft>;
  commands: Record<string, PtiCommand>;
  /** Absent entirely on a store written before this existed — normalized to
   *  `{}` by `readStoreUnsafe`, which reads as "nothing acknowledged yet". */
  lastAcknowledged: Partial<Record<PtiType, PtiLastAcknowledged>>;
}

/**
 * The UNSCOPED key this store used to write. Kept only as the adoption source
 * for a device upgrading into the per-actor scope — see `src/lib/actor-scope.ts`.
 */
const STORAGE_KEY = 'billingclerk.pti.store.v1';

/** Per-actor: a PTI submission belongs to the driver who signed it, not the phone. */
function documentKey(): string {
  return actorScopedKey(STORAGE_KEY, requireActorScope('Saved inspection reports'));
}
let mutationQueue: Promise<void> = Promise.resolve();
const storeListeners = new Set<() => void>();

/**
 * ONE draft per type, and deliberately still so.
 *
 * Keying per shift was the obvious answer to "a stale draft blocks the next
 * one" and it is the wrong one: the key is also what the durable
 * `upload-photo` commands address, so changing it would have to migrate every
 * queued photo of every install mid-flight. Retirement (`PtiDraft.retiredAt`)
 * solves the same problem without touching the address space — see that field.
 */
export function draftKey(type: PtiType): string {
  return type;
}

/** The map key `ensureCommand` files a command under. Exported because the
 *  lifecycle writes (retire, cancel, discard) address commands by identity
 *  rather than re-deriving the string in four places. */
export function ptiCommandIdentity(command: PtiCommand): string {
  return commandIdentity(command.draftKey, command.kind, command.entityId);
}

export function ptiLocalId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function emptyStore(): PtiStore {
  return { version: 2, drafts: {}, commands: {}, lastAcknowledged: {} };
}

export interface NewPtiDraftEquipment {
  reportContext?: import('@billingclerk/shared/pti-policy-contract').PtiReportContext;
  truckId: string;
  trailerId: string | null;
  tripId: string | null;
  equipmentLabel: string;
  shiftDate: string;
  timeZone: string;
}

export function newDraft(
  type: PtiType,
  templateId: string,
  clientMutationId: string,
  equipment?: NewPtiDraftEquipment
): PtiDraft {
  const now = new Date().toISOString();
  return {
    key: draftKey(type),
    reportContext: equipment?.reportContext,
    evidenceDirectoryKey: clientMutationId,
    type,
    templateId,
    clientMutationId,
    startedAt: now,
    completedAt: null,
    retiredAt: null,
    unfiledAt: null,
    truckId: equipment?.truckId ?? null,
    trailerId: equipment?.trailerId ?? null,
    tripId: equipment?.tripId ?? null,
    equipmentLabel: equipment?.equipmentLabel ?? null,
    shiftDate: equipment?.shiftDate ?? null,
    timeZone: equipment?.timeZone ?? null,
    odometer: null,
    answers: {},
    priorReview: null,
    zoneTimings: [],
    photos: [],
    signatureUri: null,
    lat: null,
    lng: null,
    inspectionId: null,
    updatedAt: now,
  };
}

function normalizeDraft(draft: PtiDraft): PtiDraft {
  return {
    ...draft,
    answers: draft.answers ?? {},
    // Absent on every draft written before the redesign. Absent MUST read as
    // "no prior review was performed" / "no zones were timed" — never as an
    // empty certification the submission would then send as fact.
    priorReview: normalizePriorReview(draft.priorReview),
    zoneTimings: draft.zoneTimings ?? [],
    photos: (draft.photos ?? []).map((photo) => ({
      ...photo,
      status: photo.status === ('uploading' as PtiPhotoStatus) ? 'queued' : photo.status,
      attempts: photo.attempts ?? 0,
    })),
    truckId: draft.truckId ?? null,
    trailerId: draft.trailerId ?? null,
    tripId: draft.tripId ?? null,
    equipmentLabel: draft.equipmentLabel ?? null,
    shiftDate: draft.shiftDate ?? null,
    timeZone: draft.timeZone ?? null,
    odometer: draft.odometer ?? null,
    signatureUri: draft.signatureUri ?? null,
    lat: draft.lat ?? null,
    lng: draft.lng ?? null,
    inspectionId: draft.inspectionId ?? null,
    completedAt: draft.completedAt ?? null,
    // Absent on every draft written before retirement existed, and absent MUST
    // read as "not retired" — the opposite default would hide a driver's
    // in-progress inspection on the first launch of this build.
    retiredAt: draft.retiredAt ?? null,
    unfiledAt: draft.unfiledAt ?? null,
  };
}

/**
 * A disposition entry written before the submit-time re-derivation existed
 * (F3) carries no `sectionKey`/`itemKey`, so the phone cannot tell which of
 * today's rows it was about. Backfilled to empty strings, which
 * `resolvePriorReviewForSubmission` reads as "unverifiable" and sends as
 * `Confirmed` — the one disposition the server can never refuse. Guessing an
 * item for it would be the defect the fix exists to remove.
 */
function normalizePriorReview(
  priorReview: PtiPriorReviewRecord | null | undefined
): PtiPriorReviewRecord | null {
  if (!priorReview) return null;
  return {
    ...priorReview,
    dispositions: (priorReview.dispositions ?? []).map((entry) => ({
      ...entry,
      sectionKey: entry.sectionKey ?? '',
      itemKey: entry.itemKey ?? '',
    })),
  };
}

/**
 * Backfill the two auth columns on commands written before they existed.
 *
 * Not cosmetic: `shouldResumeBlockedRow` compares `blockedUserId !== null`, and
 * `undefined` is not `null` — an un-normalized legacy row would be REFUSED by
 * the very sweep that exists to revive it.
 */
function normalizeCommand(command: PtiCommand): PtiCommand {
  return {
    ...command,
    blockedAuthenticationKey: command.blockedAuthenticationKey ?? null,
    blockedUserId: command.blockedUserId ?? null,
  };
}

function commandIdentity(
  draftKeyValue: string,
  kind: PtiCommandKind,
  entityId: string | null
): string {
  return `${draftKeyValue}:${kind}:${entityId ?? 'draft'}`;
}


export function ensureCommand(
  store: PtiStore,
  draft: PtiDraft,
  kind: PtiCommandKind,
  entityId: string | null,
  requestId: string
): PtiCommand {
  const identity = commandIdentity(draft.key, kind, entityId);
  const existing = store.commands[identity];
  if (existing) return existing;
  const now = new Date().toISOString();
  const command: PtiCommand = {
    id: ptiLocalId(),
    draftKey: draft.key,
    kind,
    entityId,
    requestId: commandRequestId(kind, requestId, entityId),
    status: 'queued',
    attempts: 0,
    nextAttemptAt: null,
    errorCode: null,
    error: null,
    blockedAuthenticationKey: null,
    blockedUserId: null,
    resultId: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  };
  store.commands[identity] = command;
  return command;
}

function parseObject(raw: string, label: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch (cause) {
    throw new Error(
      `Saved ${label} data is unreadable. Keep the app installed and contact support before continuing.`,
      { cause }
    );
  }
  throw new Error(
    `Saved ${label} data is unreadable. Keep the app installed and contact support before continuing.`
  );
}

async function readStoreUnsafe(): Promise<PtiStore> {
  const raw = await adoptUnscopedDocument(Storage, STORAGE_KEY, documentKey());
  if (!raw) return emptyStore();
  const parsed = parseObject(raw, 'PTI');
  if ((parsed.version !== 1 && parsed.version !== 2) || !parsed.drafts || !parsed.commands) {
    throw new Error(
      'Saved PTI data uses an unsupported format. Keep the app installed and contact support.'
    );
  }
  const store = parsed as unknown as PtiStore;
  store.version = 2;
  store.drafts = Object.fromEntries(
    Object.entries(store.drafts).map(([key, draft]) => [key, normalizeDraft(draft)])
  );
  store.commands = Object.fromEntries(
    Object.entries(store.commands).map(([key, command]) => [
      key,
      normalizeCommand(command),
    ])
  );
  // Absent on every store written before this existed. Absent MUST read as
  // "nothing acknowledged yet" — the same reasoning `retiredAt ?? null`
  // (`normalizeDraft`) uses for the field it mirrors.
  store.lastAcknowledged = store.lastAcknowledged ?? {};
  return store;
}

export async function readStore(): Promise<PtiStore> {
  let result!: PtiStore;
  const operation = mutationQueue.then(async () => {
    result = await readStoreUnsafe();
  });
  mutationQueue = operation.catch(() => undefined);
  await operation;
  return result;
}

export async function mutateStore<T>(
  mutation: (store: PtiStore) => T
): Promise<T> {
  let result!: T;
  const operation = mutationQueue.then(async () => {
    const store = await readStoreUnsafe();
    result = mutation(store);
    await Storage.setItem(documentKey(), JSON.stringify(store));
    for (const listener of storeListeners) listener();
  });
  mutationQueue = operation.catch(() => undefined);
  await operation;
  return result;
}

export async function waitForStore(): Promise<void> {
  await mutationQueue;
}

/**
 * PURGE every PTI draft and command — DEMO cold start only.
 *
 * The sibling of `purgeDemoDriverOutbox` and `purgeDemoInspectionStore`, for
 * the same reason (C-48): demo's fixture state is in-memory and resets on every
 * mount, this document is SQLite and does not. A half-submitted draft left by a
 * prior demo session is a queue the fixture reset has no memory of, and its
 * commands drain against a demo submit path that will mint a second inspection
 * id for work the tester never repeated.
 *
 * `isDemo` gates it: UNREACHABLE for a real session no matter what a caller
 * passes — see `pti-store.test.ts`.
 */
export async function purgeDemoPtiDrafts(isDemo: boolean): Promise<number> {
  if (!isDemo) return 0;
  return mutateStore((store) => {
    const purged =
      Object.keys(store.drafts).length + Object.keys(store.commands).length;
    store.drafts = {};
    store.commands = {};
    // A prior demo session's "Logged on the server" is exactly the kind of
    // stale state this purge exists to remove — the in-memory fixtures reset
    // on every mount (C-48) but this survives a real submit's retirement, and
    // must not survive a demo cold start pretending to be one.
    store.lastAcknowledged = {};
    return purged;
  });
}

export function subscribePtiStore(listener: () => void): () => void {
  storeListeners.add(listener);
  return () => storeListeners.delete(listener);
}
