import Storage from 'expo-sqlite/kv-store';
import { Paths } from 'expo-file-system';
import {
  actorScopedKey,
  adoptUnscopedDocument,
  requireActorScope,
} from '@/lib/actor-scope';
import { shouldFailNextInspectionStoreWrite } from './qa';
import type {
  DurableInspectionSession,
  DurableStore,
  OfflineCommand,
  OfflineCommandKind,
  QueueStatus,
  InspectionPhase,
  InspectionTripScope,
} from './store-types';

// The durable SHAPES live in `store-types.ts`; this file is the operations over
// them. Re-exported here so every existing `from './store'` import keeps
// working — the split is a pure move, not a migration.
export type {
  DurableInspectionSession,
  DurableStore,
  InspectionCondition,
  InspectionPhase,
  InspectionTripScope,
  OfflineCommand,
  OfflineCommandKind,
  OfflineCommandStatus,
  QueuedDamage,
  QueuedEvidence,
  QueueStatus,
  SignatureRole,
  StopFeedbackState,
} from './store-types';


// Both UNSCOPED, and kept only as adoption sources for a device upgrading into
// the per-actor scope. See `src/lib/actor-scope.ts` for why every read and write
// now goes through `documentKey()` instead.
const LEGACY_STORAGE_KEY = 'billingclerk.inspection.sessions.v1';
const STORAGE_KEY = 'billingclerk.offline.store.v2';

/** Per-actor: a signed inspection belongs to the driver who signed it. */
function documentKey(): string {
  return actorScopedKey(STORAGE_KEY, requireActorScope('Saved inspection work'));
}
let mutationQueue: Promise<void> = Promise.resolve();
const storeListeners = new Set<() => void>();

export function sessionKey(
  loadId: string,
  phase: InspectionPhase,
  vehicleId: string | null,
  tripScope: InspectionTripScope | null = null
): string {
  const direct = `${loadId}:${vehicleId ?? 'legacy'}:${phase}`;
  return tripScope
    ? `${direct}:trip:${tripScope.tripId}:${tripScope.stopId}:${tripScope.movementId}`
    : direct;
}

export function localId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function emptyStore(): DurableStore {
  // A fresh store has nothing to back-fill, so it starts with the migration
  // already marked. Without this a brand-new install would run the back-fill on
  // its first read — harmless today, but it is the kind of "runs on everyone"
  // that makes the next migration unsafe to reason about.
  return {
    version: 2,
    sessions: {},
    commands: {},
    migrations: [STOP_ASSERTION_BACKFILL],
  };
}

export function newSession(
  loadId: string,
  phase: InspectionPhase,
  vehicleId: string | null,
  tripScope: InspectionTripScope | null = null
): DurableInspectionSession {
  return {
    key: sessionKey(loadId, phase, vehicleId, tripScope),
    loadId,
    vehicleId,
    phase,
    tripScope,
    token: null,
    inspectionId: null,
    signerName: null,
    odometer: null,
    conditions: [],
    comments: null,
    signatures: {},
    signatureLocation: null,
    evidence: [],
    damages: [],
    damageCount: 0,
    finishQueuedAt: null,
    signedAt: null,
    workflowConfirmedAt: null,
    completedAt: null,
    stopAssertedAt: null,
    conditionNoDamageAt: null,
    feedback: {
      answer: null,
      notes: null,
      dismissedAt: null,
      submittedAt: null,
    },
    updatedAt: new Date().toISOString(),
  };
}

export function normalizeSession(
  session: DurableInspectionSession
): DurableInspectionSession {
  const documentUri = Paths.document.uri.endsWith('/')
    ? Paths.document.uri
    : `${Paths.document.uri}/`;
  const rebaseOwnedUri = (uri: string): string => {
    const marker = 'inspection-evidence/';
    const markerIndex = uri.indexOf(marker);
    return markerIndex === -1 ? uri : `${documentUri}${uri.slice(markerIndex)}`;
  };
  return {
    ...session,
    tripScope: session.tripScope ?? null,
    signatures: Object.fromEntries(
      Object.entries(session.signatures ?? {}).map(([role, uri]) => [
        role,
        rebaseOwnedUri(uri),
      ])
    ),
    signatureLocation: session.signatureLocation ?? null,
    evidence: (session.evidence ?? []).map((item) => ({
      ...item,
      localUri: rebaseOwnedUri(item.localUri),
      status: item.status === ('uploading' as QueueStatus) ? 'queued' : item.status,
      attempts: item.attempts ?? 0,
      // Records written before integrity checking carry neither field. Leaving
      // the digest null means they never match a new capture, so an upgrade
      // cannot retroactively reject a photo the driver already has.
      digest: item.digest ?? null,
      bytes: item.bytes ?? 0,
      conditionMarkId: item.conditionMarkId ?? null,
    })),
    // THE STORE VERSION STAYS 2. readStoreUnsafe throws on anything else, so a
    // bump bricks every installed device; normalizeSession IS the migration for
    // additive nullable fields. Every new field needs an explicit `?? null`
    // here — this function starts with `...session`, so a field with no line
    // below is `undefined` on every pre-upgrade document, and the first .map or
    // .length on it throws inside readStoreUnsafe as the unrecoverable
    // "Saved offline data is unreadable" dead end.
    damages: (session.damages ?? []).map((item) => ({
      ...item,
      status: item.status === ('uploading' as QueueStatus) ? 'queued' : item.status,
      attempts: item.attempts ?? 0,
      area: item.area ?? null,
      note: item.note ?? null,
      view: item.view ?? null,
      x: item.x ?? null,
      y: item.y ?? null,
      anchorEvidenceId: item.anchorEvidenceId ?? null,
      removedAt: item.removedAt ?? null,
    })),
    // Absent means "not asserted", and it MUST stay a bare `?? null` here. The
    // back-fill for pre-upgrade sessions cannot live in this function, because
    // this function runs on every read of every session and so cannot tell a
    // document written before the upgrade from one written a second ago —
    // defaulting from `finishQueuedAt` here would back-fill sessions written
    // AFTER this build too, and the closeout gate would be a no-op on day one.
    // The one-time marked migration in `readStoreUnsafe` is what honours the
    // old contract's promise.
    stopAssertedAt: session.stopAssertedAt ?? null,
    // Absent means "never attested", and NO back-fill exists or may exist: a
    // session written before this build genuinely holds no condition claim, and
    // defaulting it to anything else would manufacture the assertion. tsc
    // catches the omission in `newSession`; only a test catches its omission
    // HERE, because this function starts with `...session` and the field would
    // simply read back `undefined` on every pre-upgrade document.
    conditionNoDamageAt: session.conditionNoDamageAt ?? null,
    // DERIVED, never carried. A hand-incremented counter beside the list it
    // counts drifts the moment removal exists, and this one is read by the
    // review card that makes the driver's clean-vehicle claim.
    damageCount: (session.damages ?? []).filter((item) => !item.removedAt).length,
    odometer: session.odometer ?? null,
    conditions: session.conditions ?? [],
    comments: session.comments ?? null,
    finishQueuedAt: session.finishQueuedAt ?? null,
    signedAt: session.signedAt ?? null,
    workflowConfirmedAt: session.workflowConfirmedAt ?? null,
    completedAt: session.completedAt ?? null,
    feedback: {
      answer: session.feedback?.answer ?? null,
      notes: session.feedback?.notes ?? null,
      dismissedAt: session.feedback?.dismissedAt ?? null,
      submittedAt: session.feedback?.submittedAt ?? null,
    },
  };
}

function commandRequestId(kind: OfflineCommandKind, id: string): string {
  return `ios-${kind}-${id}`.replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, 120);
}

function commandIdentity(
  sessionKeyValue: string,
  kind: OfflineCommandKind,
  entityId: string | null
): string {
  return `${sessionKeyValue}:${kind}:${entityId ?? 'session'}`;
}

export function ensureCommand(
  store: DurableStore,
  session: DurableInspectionSession,
  kind: OfflineCommandKind,
  entityId: string | null
): OfflineCommand {
  const identity = commandIdentity(session.key, kind, entityId);
  const existing = Object.values(store.commands).find(
    (command) =>
      command.sessionKey === session.key &&
      command.kind === kind &&
      command.entityId === entityId
  );
  if (existing) return existing;
  const now = new Date().toISOString();
  const id = localId();
  const command: OfflineCommand = {
    id,
    sessionKey: session.key,
    kind,
    entityId,
    requestId: commandRequestId(kind, id),
    status: 'queued',
    attempts: 0,
    nextAttemptAt: null,
    errorCode: null,
    error: null,
    blockedAuthenticationKey: null,
    blockedUserId: null,
    reason: null,
    detail: null,
    refusalAttempts: 0,
    refusalResumedAt: null,
    supersededAt: null,
    // Stamped by the mint that KNOWS the name — `queueInspectionFinish` — not
    // here: this function mints eight kinds of command and only one of them
    // carries a legal name.
    signerName: null,
    resultId: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  };
  store.commands[identity] = command;
  return command;
}

/** The command for one entity, or null. */
export function findCommand(
  store: DurableStore,
  sessionKeyValue: string,
  kind: OfflineCommandKind,
  entityId: string | null
): OfflineCommand | null {
  return (
    Object.values(store.commands).find(
      (command) =>
        command.sessionKey === sessionKeyValue &&
        command.kind === kind &&
        command.entityId === entityId
    ) ?? null
  );
}

/**
 * Drop a command so `ensureCommand` can mint a fresh one — a NEW command id and
 * therefore a NEW requestId, which is the clientMutationId the server compares.
 *
 * ONLY legal for a command with `attempts === 0`. claimCommand increments
 * attempts BEFORE the network call, so any higher value means a request may
 * have reached the server and committed a row whose response was lost. Dropping
 * it there re-sends the edited payload under a different identity: the original
 * row survives, unreferenced and undeletable, and the signed BOL prints both the
 * wrong mark and the corrected one. Retrying under the SAME requestId is what
 * makes the server hand back the existing row instead.
 */
export function removeCommand(
  store: DurableStore,
  sessionKeyValue: string,
  kind: OfflineCommandKind,
  entityId: string | null
): boolean {
  const entry = Object.entries(store.commands).find(
    ([, command]) =>
      command.sessionKey === sessionKeyValue &&
      command.kind === kind &&
      command.entityId === entityId
  );
  if (!entry) return false;
  const [identity, command] = entry;
  if (command.attempts !== 0) return false;
  delete store.commands[identity];
  return true;
}

/**
 * Drop the backoff on a session's `sign-inspection` command so the next drain
 * sends it immediately.
 *
 * Narrow on purpose, and every clause is load-bearing:
 *
 * - `retryable` ONLY. `done` is settled, `blocked` is terminal and must be
 *   revived by its own recovery path, `queued` and `syncing` have no backoff to
 *   clear, and `needs_attention` is a SERVER refusal whose backoff is what keeps
 *   a refusal that has not cleared off the radio.
 * - `attempts` is never touched, so the retry replays under the SAME requestId
 *   and the server's idempotency guard still recognises it.
 * - Nothing is deleted and no status is rewritten.
 *
 * It exists because the send-time condition check in `transport.signInspection`
 * throws a plain Error, which is retryable with a backoff capped at minutes. A
 * driver who fixes the problem — records a mark, or reports no damage — would
 * otherwise stand at the car waiting out a timer they cannot see.
 *
 * It lives HERE, beside `ensureCommand`/`findCommand`/`removeCommand`, rather
 * than in `command-repository.ts` where the brief put it: that module already
 * imports `condition-repository.ts`, and `condition-repository.ts` is what needs
 * to call this. Closing that cycle is defect class C-21, and this function is
 * the same shape as its neighbours — a synchronous operation over a store the
 * caller is already inside.
 */
export function rearmSignCommand(store: DurableStore, sessionKeyValue: string): void {
  for (const command of Object.values(store.commands)) {
    if (
      command.sessionKey !== sessionKeyValue ||
      command.kind !== 'sign-inspection' ||
      command.status !== 'retryable'
    ) {
      continue;
    }
    command.nextAttemptAt = null;
    command.updatedAt = new Date().toISOString();
  }
}

/**
 * Bring a session's still-backing-off REMOVALS forward once it is signed.
 *
 * The signature carries the device's declared removals and the server applies
 * them inside the signing transaction (F6), so by the time `sign-inspection`
 * reaches `done` every declared mark is already gone from the database. The
 * delete that lost the race is now certain to succeed — `DELETE
 * /api/inspect/damage` probes existence ahead of its signed guard and answers
 * `damage_not_found`, which `deleteDamage` treats as the state it asked for —
 * but it may be parked on a backoff of up to five minutes, so without this a
 * tombstone waits an arbitrary number of passes for work already finished.
 *
 * Modelled on `rearmSignCommand` clause for clause, and the narrowness is the
 * point. `retryable` ONLY: `blocked` is terminal and belongs to its own
 * recovery path, `needs_attention` carries a refusal budget this must not
 * spend, and `queued`/`syncing` have no backoff to clear. `attempts` is never
 * touched, so the retry replays under the SAME requestId. Nothing is deleted
 * and no status is rewritten — this changes only WHEN a command that was going
 * to run anyway becomes due.
 *
 * Beside `rearmSignCommand` for the reason that one gives: `condition-repository.ts`
 * is the caller, `command-repository.ts` already imports it, and closing that
 * cycle is defect class C-21.
 */
export function releaseSettledRemovalBackoff(
  store: DurableStore,
  sessionKeyValue: string
): void {
  const sign = findCommand(store, sessionKeyValue, 'sign-inspection', null);
  if (sign?.status !== 'done') return;
  for (const command of Object.values(store.commands)) {
    if (
      command.sessionKey !== sessionKeyValue ||
      command.kind !== 'delete-damage' ||
      command.status !== 'retryable' ||
      command.nextAttemptAt === null
    ) {
      continue;
    }
    command.nextAttemptAt = null;
    command.updatedAt = new Date().toISOString();
  }
}

function migrateLegacySessions(
  sessions: Record<string, DurableInspectionSession>
): DurableStore {
  const store = emptyStore();
  for (const [key, rawSession] of Object.entries(sessions)) {
    const session = normalizeSession(rawSession);
    store.sessions[key] = session;
    if (session.completedAt) continue;
    for (const item of session.evidence.filter((value) => value.status !== 'done')) {
      ensureCommand(store, session, 'upload-evidence', item.id);
    }
    for (const item of session.damages.filter((value) => value.status !== 'done')) {
      ensureCommand(store, session, 'upload-damage', item.id);
    }
  }
  return store;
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

export const STOP_ASSERTION_BACKFILL = 'stop-assertion-backfill-v1';

/**
 * Honour the promise the OLD contract already made, exactly once per device.
 *
 * Before the closeout gate existed, `queueInspectionFinish` minted a
 * `confirm-workflow` the moment the driver tapped Finish — a live promise to
 * advance the load. Reading `stopAssertedAt` back as null on those sessions
 * withholds that command FOREVER: the driver signs Tuesday offline, updates
 * overnight, reconnects Wednesday, watches the uploads and the signature drain,
 * and the load silently never leaves `VinVerified`.
 *
 * `finishQueuedAt` is the precise marker of that population — it is written by
 * `queueInspectionFinish` and nothing else — so back-filling from it is exactly
 * "sessions that already carried the old promise".
 *
 * MARKED, and that is the whole reason it lives here rather than in
 * `normalizeSession`. That function runs on every read of every session and
 * cannot tell a pre-upgrade document from one written a second ago, so the same
 * default there would back-fill sessions written AFTER this build and turn the
 * gate into a no-op on day one.
 */
function applyStopAssertionBackfill(store: DurableStore): void {
  store.migrations = store.migrations ?? [];
  if (store.migrations.includes(STOP_ASSERTION_BACKFILL)) return;
  for (const session of Object.values(store.sessions)) {
    if (session.finishQueuedAt && !session.stopAssertedAt) {
      session.stopAssertedAt = session.finishQueuedAt;
    }
  }
  store.migrations.push(STOP_ASSERTION_BACKFILL);
}

async function readStoreUnsafe(): Promise<DurableStore> {
  const key = documentKey();
  const raw = await adoptUnscopedDocument(Storage, STORAGE_KEY, key);
  if (raw) {
    const parsed = parseObject(raw, 'offline');
    if (parsed.version !== 2 || !parsed.sessions || !parsed.commands) {
      throw new Error(
        'Saved offline data uses an unsupported format. Keep the app installed and contact support.'
      );
    }
    const store = parsed as unknown as DurableStore;
    store.sessions = Object.fromEntries(
      Object.entries(store.sessions).map(([key, session]) => [
        key,
        normalizeSession(session),
      ])
    );
    applyStopAssertionBackfill(store);
    // THIS is the commands' migration, and it is NOT normalizeSession — that
    // function walks sessions only. Every additive command field needs an
    // explicit `?? null` here or a pre-upgrade row reads back `undefined` while
    // the type claims `string | null`, and the `parsed as unknown as
    // DurableStore` cast above guarantees tsc never sees it. No unit test
    // catches it either, because every fixture seeds a fresh store.
    store.commands = Object.fromEntries(
      Object.entries(store.commands).map(([key, command]) => [
        key,
        {
          ...command,
          blockedAuthenticationKey: command.blockedAuthenticationKey ?? null,
          blockedUserId: command.blockedUserId ?? null,
          reason: command.reason ?? null,
          detail: command.detail ?? null,
          refusalAttempts: command.refusalAttempts ?? 0,
          refusalResumedAt: command.refusalResumedAt ?? null,
          // Hydrating a store written before this field existed: absent means
          // "not superseded", never undefined leaking into a boolean test.
          supersededAt: command.supersededAt ?? null,
          // A sign command queued by a build that did not stamp the legal name
          // carries none. `signInspection` falls back to the session for those.
          signerName: command.signerName ?? null,
        },
      ])
    );
    return store;
  }

  const legacyRaw = await Storage.getItem(LEGACY_STORAGE_KEY);
  if (!legacyRaw) return emptyStore();
  const migrated = migrateLegacySessions(
    parseObject(legacyRaw, 'inspection') as unknown as Record<
      string,
      DurableInspectionSession
    >
  );
  await Storage.setItem(key, JSON.stringify(migrated));
  // Deleted, for the same reason `adoptUnscopedDocument` deletes the v2 key:
  // this document is device-global and records no owner, so the FIRST actor to
  // read after the upgrade adopts it and no second actor may inherit it.
  await Storage.removeItem(LEGACY_STORAGE_KEY);
  return migrated;
}

export async function readStore(): Promise<DurableStore> {
  let result!: DurableStore;
  const operation = mutationQueue.then(async () => {
    result = await readStoreUnsafe();
  });
  mutationQueue = operation.catch(() => undefined);
  await operation;
  return result;
}

export async function mutateStore<T>(
  mutation: (store: DurableStore) => T
): Promise<T> {
  let result!: T;
  const operation = mutationQueue.then(async () => {
    const store = await readStoreUnsafe();
    result = mutation(store);
    if (await shouldFailNextInspectionStoreWrite()) {
      throw new Error('Phase 5 QA: simulated durable storage write failure.');
    }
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
 * PURGE every inspection session and command — DEMO cold start only.
 *
 * The sibling of `purgeDemoDriverOutbox` (`offline/driver-outbox.ts`) and it
 * exists for the same defect, one layer deeper (C-48). `app-provider.tsx`'s
 * `demoLoadOverrides` is plain React state: it starts EMPTY on every mount, and
 * that emptiness IS the demo's reset to the fixture baseline. This store is
 * SQLite and outlives the process, so after a relaunch a still-pending
 * `confirm-workflow` command drains against a fixture load with zero
 * signatures — its `sign-inspection` sibling is already a `done` tombstone, so
 * `onDemoSigned` never fires again — and `demoWorkflowRefusal` answers
 * `inspection_missing` forever. The load is then wedged with no path forward,
 * which is exactly what the 2026-09-08 smoke run recorded (findings 15/20).
 *
 * `isDemo` gates it the way the driver outbox's does: UNREACHABLE for a real
 * session no matter what a caller passes — see `store.test.ts`.
 */
export async function purgeDemoInspectionStore(isDemo: boolean): Promise<number> {
  if (!isDemo) return 0;
  return mutateStore((store) => {
    const purged =
      Object.keys(store.sessions).length + Object.keys(store.commands).length;
    store.sessions = {};
    store.commands = {};
    return purged;
  });
}

export function subscribeOfflineStore(listener: () => void): () => void {
  storeListeners.add(listener);
  return () => storeListeners.delete(listener);
}

// The command→session projection lives in `command-projection.ts` (a pure
// function, split out at the 600-line ceiling) and is re-exported here so every
// existing `from './store'` import keeps working.
export { updateCommandItem } from './command-projection';
