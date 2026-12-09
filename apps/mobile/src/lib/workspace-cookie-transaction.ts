import { storageAdapter } from '@better-auth/expo/client';
import * as SecureStore from 'expo-secure-store';
import type { WorkspaceContinuation } from './workspace-session';
import { WorkspaceSessionChangedError, WorkspaceStateUnconfirmedError } from './workspace-state';

const AUTH_KEY = 'billingclerk_cookie';
const SELECTION_KEY = 'billingclerk_active_workspace_v1';
const CHUNK_MARKER = '\u0001ba-chunks:';
const cookieStorage = storageAdapter(SecureStore);
type NativeWrite = readonly [key: string, value: string];

function snapshotCookieKeys(): Map<string, string | null> {
  const snapshot = new Map<string, string | null>();
  for (const key of [AUTH_KEY, SELECTION_KEY]) {
    const base = SecureStore.getItem(key);
    snapshot.set(key, base);
    if (!base?.startsWith(CHUNK_MARKER)) continue;
    const count = Number(base.slice(CHUNK_MARKER.length));
    if (!Number.isInteger(count) || count < 1 || count > 1024) throw new WorkspaceStateUnconfirmedError();
    for (let index = 0; index < count; index += 1) {
      const chunkKey = `${key}.${index}`;
      const value = SecureStore.getItem(chunkKey);
      if (value === null) throw new WorkspaceStateUnconfirmedError();
      snapshot.set(chunkKey, value);
    }
  }
  return snapshot;
}

function matches(snapshot: Map<string, string | null>): boolean {
  return [...snapshot].every(([key, value]) => SecureStore.getItem(key) === value);
}

/** Let the installed SDK encode into memory, then commit/rollback the entire
 * native pair synchronously. Its per-chunk awaits never touch real credentials. */
export async function persistWorkspaceCookiePair(
  continuation: WorkspaceContinuation, nextCookie: string, nextSelection: string
): Promise<void> {
  continuation.assertCurrent();
  const previousRaw = snapshotCookieKeys();
  const previousCookie = cookieStorage.getItem(AUTH_KEY);
  const previousSelection = cookieStorage.getItem(SELECTION_KEY);
  if (!previousCookie) throw new WorkspaceStateUnconfirmedError();
  const writes: NativeWrite[] = [];
  const staging = storageAdapter({
    getItem: () => null,
    setItem: (key: string, value: string) => { writes.push([key, value]); },
  });
  await staging.setItem(AUTH_KEY, nextCookie);
  await staging.setItem(SELECTION_KEY, nextSelection);
  continuation.assertCurrent();
  if (!matches(previousRaw)) throw new WorkspaceSessionChangedError();
  // No awaits below: auth callbacks cannot interleave with a partial native
  // write or with rollback, even when another adapter is staging a sign-in.
  for (const [key] of writes) {
    if (!/^(billingclerk_cookie|billingclerk_active_workspace_v1)(\.\d+)?$/.test(key)) {
      throw new WorkspaceStateUnconfirmedError();
    }
    if (!previousRaw.has(key)) previousRaw.set(key, SecureStore.getItem(key));
  }
  try {
    for (const [key, value] of writes) SecureStore.setItem(key, value);
    if (cookieStorage.getItem(AUTH_KEY) !== nextCookie ||
      cookieStorage.getItem(SELECTION_KEY) !== nextSelection) throw new WorkspaceStateUnconfirmedError();
    continuation.assertCurrent();
  } catch {
    // Restore all existing raw values, including both keys. There is no sync
    // native deletion; any new key that cannot return to absence fails closed.
    for (const [key, value] of previousRaw) {
      if (value !== null) {
        try { SecureStore.setItem(key, value); } catch { /* Verify below. */ }
      }
    }
    let restored = false;
    try {
      restored = matches(previousRaw) && cookieStorage.getItem(AUTH_KEY) === previousCookie &&
        cookieStorage.getItem(SELECTION_KEY) === previousSelection;
    } catch { /* A failed read cannot prove restoration. */ }
    if (!restored) {
      let failedRaw: Map<string, string | null>;
      try { failedRaw = new Map([...previousRaw.keys()].map((key) => [key, SecureStore.getItem(key)])); }
      catch {
        // Error visibility only; this session fence never authorizes a write.
        throw new WorkspaceStateUnconfirmedError(continuation.isSessionCurrent);
      }
      throw new WorkspaceStateUnconfirmedError(() => {
        try { return continuation.isSessionCurrent() && matches(failedRaw); } catch { return false; }
      });
    }
    throw new Error('This device could not save the workspace safely. The previous workspace remains selected.');
  }
}
