import Storage from 'expo-sqlite/kv-store';
import { z } from 'zod';
// Deadline-bounded: an unbounded request on a dead network never settles, so
// the fallback below would never run and a cold offline launch would hang
// forever instead of serving this snapshot.
import { apiRequestWithDeadline } from '@/lib/api';
import { isTransportFailure } from './transport-failures';

export { isTransportFailure };

interface SnapshotEntry {
  value: unknown;
  updatedAt: string;
}

interface SnapshotStore {
  version: 1;
  entries: Record<string, SnapshotEntry>;
}

export interface CachedResult<T> {
  data: T;
  fromCache: boolean;
  cachedAt: string | null;
}

const STORAGE_KEY = 'billingclerk.mobile.snapshots.v1';
let mutationQueue: Promise<void> = Promise.resolve();

async function readStore(): Promise<SnapshotStore> {
  const raw = await Storage.getItem(STORAGE_KEY);
  if (!raw) return { version: 1, entries: {} };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'version' in parsed &&
      parsed.version === 1 &&
      'entries' in parsed &&
      typeof parsed.entries === 'object' &&
      parsed.entries !== null
    ) {
      return parsed as SnapshotStore;
    }
  } catch (cause) {
    throw new Error(
      'Saved workspace data is unreadable. Keep the app installed and contact support.',
      { cause }
    );
  }
  throw new Error(
    'Saved workspace data uses an unsupported format. Keep the app installed and contact support.'
  );
}

async function saveSnapshot<T>(key: string, value: T): Promise<string> {
  let updatedAt = '';
  const operation = mutationQueue.then(async () => {
    const store = await readStore();
    updatedAt = new Date().toISOString();
    store.entries[key] = { value, updatedAt };
    await Storage.setItem(STORAGE_KEY, JSON.stringify(store));
  });
  mutationQueue = operation.catch(() => undefined);
  await operation;
  return updatedAt;
}

async function loadSnapshot<T>(
  key: string,
  schema: z.ZodType<T>
): Promise<{ data: T; cachedAt: string } | null> {
  await mutationQueue;
  const entry = (await readStore()).entries[key];
  if (!entry) return null;
  return { data: schema.parse(entry.value), cachedAt: entry.updatedAt };
}

export async function cachedApiRequest<T>(
  key: string,
  path: string,
  schema: z.ZodType<T>,
  init?: RequestInit
): Promise<CachedResult<T>> {
  try {
    const data = await apiRequestWithDeadline(path, schema, init);
    await saveSnapshot(key, data);
    return { data, fromCache: false, cachedAt: null };
  } catch (cause) {
    // Only a transport-level failure proves that the server is unreachable.
    // Never hide 401/403 revocation, a server rejection, or response-schema
    // drift behind previously authorized workspace data.
    if (!isTransportFailure(cause)) throw cause;
    const cached = await loadSnapshot(key, schema);
    if (cached) {
      return {
        data: cached.data,
        fromCache: true,
        cachedAt: cached.cachedAt,
      };
    }
    throw cause;
  }
}
