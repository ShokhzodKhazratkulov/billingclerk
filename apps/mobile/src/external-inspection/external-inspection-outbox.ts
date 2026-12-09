import Storage from 'expo-sqlite/kv-store';
import { z } from 'zod';
import {
  externalInspectionAttestationInputSchema, externalInspectionReceiptSchema,
  type ExternalInspectionAttestationInput,
} from '@billingclerk/shared/external-inspection/contract';
import { actorScopedKey, currentActorScope, requireActorScope, sameActor, type ActorScope } from '@/lib/actor-scope';
import { apiRequestWithDeadline } from '@/lib/api';
import { ApiRequestError } from '@/lib/api-error';

const entrySchema = z.object({
  input: externalInspectionAttestationInputSchema,
  status: z.enum(['queued', 'sending', 'retryable', 'needs_attention', 'done', 'superseded']),
  error: z.string().nullable(),
  refusalCode: z.string().nullable().default(null),
  supersededByRequestId: z.string().nullable().default(null),
  blockedAuthenticationKey: z.string().nullable(),
  attempts: z.number().int().nonnegative().default(0),
  nextAttemptAt: z.string().datetime().nullable().default(null),
  receipt: externalInspectionReceiptSchema.nullable(),
});
const outboxSchema = z.object({ version: z.literal(1), entries: z.array(entrySchema) });
export type ExternalInspectionOutbox = z.infer<typeof outboxSchema>;
export type ExternalInspectionOutboxEntry = z.infer<typeof entrySchema>;
function isPending(entry: ExternalInspectionOutboxEntry) { return entry.status !== 'done' && entry.status !== 'superseded'; }
export function canCorrectExternalInspectionAnswer(entry: ExternalInspectionOutboxEntry): boolean {
  return entry.status === 'needs_attention' && ['vehicle_scope_changed', 'policy_changed', 'invalid_time'].includes(entry.refusalCode ?? '');
}
const KEY = 'haulspan.external-inspection.outbox.v1';
let writes: Promise<void> = Promise.resolve();
let syncing: Promise<{ completed: number; pending: number }> | null = null;
const listeners = new Set<() => void>();
export function newExternalInspectionRequestId(): string {
  return `external-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function scopeKey(scope: ActorScope) { return actorScopedKey(KEY, scope); }
async function read(scope: ActorScope): Promise<ExternalInspectionOutbox> {
  const raw = await Storage.getItem(scopeKey(scope));
  if (!raw) return { version: 1, entries: [] };
  try { return outboxSchema.parse(JSON.parse(raw)); }
  catch (cause) { throw new Error('Saved inspection answers cannot be read. Keep the app installed and contact support.', { cause }); }
}
async function mutate<T>(scope: ActorScope, update: (outbox: ExternalInspectionOutbox) => T): Promise<T> {
  const next = writes.then(async () => {
    const outbox = await read(scope);
    const result = update(outbox);
    await Storage.setItem(scopeKey(scope), JSON.stringify(outbox));
    for (const listener of listeners) listener();
    return result;
  });
  writes = next.then(() => undefined, () => undefined);
  return next;
}
export function subscribeExternalInspectionOutbox(listener: () => void): () => void {
  listeners.add(listener); return () => { listeners.delete(listener); };
}
export async function readExternalInspectionOutbox(scope = requireActorScope('Saved inspection answers')): Promise<ExternalInspectionOutbox> {
  await writes;
  return read(scope);
}
export async function externalInspectionPendingCount(scope?: ActorScope): Promise<number> {
  return (await readExternalInspectionOutbox(scope)).entries.filter(isPending).length;
}
export async function enqueueExternalInspectionAttestation(input: ExternalInspectionAttestationInput, supersedesRequestId?: string) {
  const scope = requireActorScope('Saved inspection answers');
  const parsed = externalInspectionAttestationInputSchema.parse(input);
  return mutate(scope, (outbox) => {
    const existing = outbox.entries.find((entry) => entry.input.requestId === parsed.requestId);
    if (existing) {
      if (JSON.stringify(existing.input) !== JSON.stringify(parsed)) throw new Error('This saved answer has a different request identity.');
      return existing;
    }
    const awaiting = outbox.entries.filter((row) => row.input.loadId === parsed.loadId && isPending(row));
    if (awaiting.some((row) => row.input.requestId !== supersedesRequestId)) {
      throw new Error('Your saved answer must finish sending before you submit another answer for this load.');
    }
    const entry: ExternalInspectionOutboxEntry = {
      input: parsed, status: 'queued', error: null, blockedAuthenticationKey: null,
      attempts: 0, nextAttemptAt: null, receipt: null, refusalCode: null, supersededByRequestId: null,
    };
    if (supersedesRequestId) {
      const prior = outbox.entries.find((row) => row.input.requestId === supersedesRequestId);
      if (!prior || prior.input.loadId !== parsed.loadId || !canCorrectExternalInspectionAnswer(prior)) {
        throw new Error('The earlier answer must finish sending before you replace it.');
      }
      // Only an explicit correction after a named, definitive rejection can retire an intent.
      // Unknown outcomes retain their request identity and must replay to a server receipt.
      prior.status = 'superseded'; prior.supersededByRequestId = parsed.requestId;
    }
    outbox.entries.push(entry);
    return entry;
  });
}
export async function retryExternalInspectionOutbox(): Promise<void> {
  const scope = requireActorScope('Saved inspection answers');
  await mutate(scope, (outbox) => {
    for (const entry of outbox.entries) {
      if (!isPending(entry)) continue;
      entry.status = 'queued'; entry.error = null; entry.blockedAuthenticationKey = null; entry.nextAttemptAt = null;
    }
  });
}
export async function nextExternalInspectionRetryAt(): Promise<string | null> {
  const pending = (await readExternalInspectionOutbox()).entries
    .filter((entry) => entry.status === 'retryable' && entry.nextAttemptAt !== null)
    .map((entry) => entry.nextAttemptAt as string).sort();
  return pending[0] ?? null;
}

function errorCode(cause: ApiRequestError): string | null {
  const detail = cause.body;
  return detail && typeof detail === 'object' && 'code' in detail && typeof detail.code === 'string' ? detail.code : null;
}

async function drain(authenticationKey: string): Promise<{ completed: number; pending: number }> {
  const scope = requireActorScope('Saved inspection answers');
  let completed = 0;
  const entries = (await read(scope)).entries;
  const stoppedLoads = new Set<string>();
  for (const original of entries) {
    if (!sameActor(scope, currentActorScope())) break;
    if (!isPending(original)) continue;
    if (stoppedLoads.has(original.input.loadId)) continue;
    if (original.nextAttemptAt && Date.parse(original.nextAttemptAt) > Date.now()) {
      stoppedLoads.add(original.input.loadId); continue;
    }
    if (original.status === 'needs_attention' &&
        (!original.blockedAuthenticationKey || original.blockedAuthenticationKey === authenticationKey)) {
      stoppedLoads.add(original.input.loadId); continue;
    }
    const shouldSend = await mutate(scope, (outbox) => {
      const entry = outbox.entries.find((row) => row.input.requestId === original.input.requestId);
      if (!entry || !isPending(entry)) return false;
      entry.status = 'sending'; entry.attempts += 1;
      return true;
    });
    if (!shouldSend) continue;
    if (!sameActor(scope, currentActorScope())) break;
    try {
      const receipt = await apiRequestWithDeadline('/api/mobile/v1/external-inspections/attestations', externalInspectionReceiptSchema, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(original.input),
      });
      // Persist the receipt to its original actor even if they signed out while the request was in flight.
      await mutate(scope, (outbox) => {
        const entry = outbox.entries.find((row) => row.input.requestId === original.input.requestId);
        if (entry) { entry.status = 'done'; entry.receipt = receipt; entry.error = null; entry.refusalCode = null; entry.blockedAuthenticationKey = null; entry.nextAttemptAt = null; }
      });
      completed += 1;
    } catch (cause) {
      const auth = cause instanceof ApiRequestError && [401, 403].includes(cause.status);
      const pendingDelivery = cause instanceof ApiRequestError && errorCode(cause) === 'delivery_pending';
      const needsAttention = cause instanceof ApiRequestError && cause.status >= 400 && cause.status < 500 && cause.status !== 429 && !pendingDelivery;
      await mutate(scope, (outbox) => {
        const entry = outbox.entries.find((row) => row.input.requestId === original.input.requestId);
        if (entry) {
          entry.status = needsAttention ? 'needs_attention' : 'retryable';
          entry.error = cause instanceof Error ? cause.message : 'The inspection answer has not sent yet.';
          entry.refusalCode = cause instanceof ApiRequestError ? errorCode(cause) : null;
          entry.blockedAuthenticationKey = auth ? authenticationKey : null;
          const delayMs = cause instanceof ApiRequestError && cause.retryAfterSeconds !== null
            ? Math.max(2_000, cause.retryAfterSeconds * 1000)
            : Math.min(60_000, 2_000 * 2 ** Math.min(entry.attempts - 1, 5));
          entry.nextAttemptAt = needsAttention ? null : new Date(Date.now() + delayMs).toISOString();
        }
      });
      stoppedLoads.add(original.input.loadId);
      if (auth || !(cause instanceof ApiRequestError) || cause.status >= 500 || cause.status === 429) break;
    }
  }
  return { completed, pending: (await read(scope)).entries.filter(isPending).length };
}
export function syncExternalInspectionOutbox(authenticationKey: string): Promise<{ completed: number; pending: number }> {
  if (syncing) return syncing;
  syncing = drain(authenticationKey).finally(() => { syncing = null; });
  return syncing;
}
