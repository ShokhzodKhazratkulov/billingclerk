"use client";

/**
 * Draft-state storage with a three-tier fallback:
 * DeviceStorage (9.0) → CloudStorage (6.9) → in-memory.
 *
 * COMPLIANCE: initData NEVER goes here. This holds inspection draft metadata
 * only — checklist progress, damage annotations, upload-queue bookkeeping.
 * Photo bytes do not fit (DeviceStorage caps near 5 MB per user) and are
 * staged by PhotoBlobStoreCapability instead.
 *
 * Telegram exposes both stores as callback APIs with an identical shape, so one
 * promisifying wrapper serves either backend.
 */

import type {
  KeyValueStorageCapability,
  PhotoBlobStoreCapability,
} from "@/lib/tma/core/capabilities";
import { TMA_MIN_VERSION } from "@/lib/tma/core/capabilities";
import {
  getWebApp,
  supports,
  type TelegramAsyncStorage,
} from "@/lib/tma/platform/telegram-host";

function promisify<T>(
  run: (resolve: (value: T) => void, reject: (error: Error) => void) => void
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    try {
      run(resolve, reject);
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

function wrapTelegramStorage(
  resolveStore: () => TelegramAsyncStorage | null,
  backend: "device" | "cloud"
): KeyValueStorageCapability {
  return {
    isSupported: true,
    backend,
    get(key) {
      const store = resolveStore();
      if (!store) return Promise.resolve(null);
      return promisify<string | null>((resolve) => {
        store.getItem(key, (error, value) => {
          // A read failure is not fatal for draft state: the caller simply
          // starts a fresh draft rather than surfacing an error to a driver
          // standing at a pickup.
          resolve(error ? null : (value ?? null));
        });
      });
    },
    set(key, value) {
      const store = resolveStore();
      if (!store) return Promise.resolve();
      return promisify<void>((resolve) => {
        store.setItem(key, value, () => resolve());
      });
    },
    remove(key) {
      const store = resolveStore();
      if (!store) return Promise.resolve();
      return promisify<void>((resolve) => {
        store.removeItem(key, () => resolve());
      });
    },
  };
}

/** Last-resort backend. Draft state survives navigation but not an app kill —
 *  which is exactly what the DeviceStorage tier exists to prevent. */
function createMemoryStorage(): KeyValueStorageCapability {
  const map = new Map<string, string>();
  return {
    isSupported: false,
    backend: "memory",
    get: (key) => Promise.resolve(map.get(key) ?? null),
    set: (key, value) => {
      map.set(key, value);
      return Promise.resolve();
    },
    remove: (key) => {
      map.delete(key);
      return Promise.resolve();
    },
  };
}

/**
 * Pick the best available draft-state backend at call time.
 *
 * Resolved once per platform construction rather than per operation: a driver's
 * client cannot gain DeviceStorage mid-session, and a stable `backend` value
 * keeps the handoff compliance matrix honest about what actually served.
 */
export function createDraftStorageCapability(): KeyValueStorageCapability {
  const app = getWebApp();
  if (app?.DeviceStorage && supports(TMA_MIN_VERSION.deviceStorage)) {
    return wrapTelegramStorage(() => getWebApp()?.DeviceStorage ?? null, "device");
  }
  if (app?.CloudStorage) {
    return wrapTelegramStorage(() => getWebApp()?.CloudStorage ?? null, "cloud");
  }
  return createMemoryStorage();
}

/**
 * Last-resort photo staging: memory only.
 *
 * Used where IndexedDB is unavailable (some embedded webviews, private
 * browsing). Bytes do NOT survive an app kill here, which is why isSupported is
 * false — see platform/indexeddb-photo-store.ts for the durable backend and
 * core/upload-queue.ts for the retry policy that consumes both.
 */
export function createMemoryPhotoBlobStore(): PhotoBlobStoreCapability {
  const blobs = new Map<string, Blob>();
  return {
    isSupported: false,
    backend: "memory",
    put(id, blob) {
      blobs.set(id, blob);
      return Promise.resolve();
    },
    get: (id) => Promise.resolve(blobs.get(id) ?? null),
    remove(id) {
      blobs.delete(id);
      return Promise.resolve();
    },
    pendingIds: () => Promise.resolve([...blobs.keys()]),
  };
}
