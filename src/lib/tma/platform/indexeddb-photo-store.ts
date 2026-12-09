"use client";

/**
 * Durable pre-ack photo staging, backed by IndexedDB.
 *
 * Closes the gap recorded in docs/TMA_PHASE_STATUS.md: photos previously lived
 * only in memory while a serial upload was in flight, so an app kill or crash
 * before R2 acknowledged the upload lost the photo SILENTLY — the driver
 * believed it was captured.
 *
 * R2 remains the canonical store. This is strictly the staging buffer between
 * shutter and ack. IndexedDB rather than Telegram DeviceStorage because that
 * caps near 5 MB per user, which one inspection exceeds; the upload-queue
 * METADATA still lives in DeviceStorage, keyed by the same item ids.
 *
 * Platform layer by definition (it touches a browser API). React Native swaps
 * in an expo-file-system implementation behind the same interface; the queue
 * reducer in core/ is untouched by either.
 */

import type { PhotoBlobStoreCapability } from "@/lib/tma/core/capabilities";
import { createMemoryPhotoBlobStore } from "@/lib/tma/platform/telegram-storage";

const DB_NAME = "tma-photo-staging";
const DB_VERSION = 1;
const STORE = "blobs";

function promisifyRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
    // Private-browsing modes and some embedded webviews block IndexedDB by
    // hanging rather than erroring. Fail over to memory instead of leaving the
    // capture flow waiting on a promise that never settles.
    request.onblocked = () => reject(new Error("IndexedDB blocked"));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const db = await openDatabase();
  try {
    const transaction = db.transaction(STORE, mode);
    const result = await promisifyRequest(run(transaction.objectStore(STORE)));
    return result;
  } finally {
    db.close();
  }
}

/** True when IndexedDB is usable in this context. */
export function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

/**
 * IndexedDB-backed staging.
 *
 * Every operation degrades to a documented no-op value rather than throwing: a
 * storage failure must not break the capture flow. The worst case is the old
 * behaviour (bytes only in memory), which is strictly better than a driver
 * being blocked at a pickup by a database error.
 */
export function createIndexedDbPhotoStore(): PhotoBlobStoreCapability {
  return {
    isSupported: true,
    backend: "indexeddb",
    async put(id, blob) {
      try {
        await withStore("readwrite", (store) => store.put(blob, id));
      } catch {
        // Swallowed deliberately: the upload still proceeds from the in-memory
        // blob the caller holds. Losing durability is a degradation, not a
        // reason to fail the capture.
      }
    },
    async get(id) {
      try {
        const value = await withStore<Blob | undefined>("readonly", (store) => store.get(id));
        return value ?? null;
      } catch {
        return null;
      }
    },
    async remove(id) {
      try {
        await withStore("readwrite", (store) => store.delete(id));
      } catch {
        // A failed cleanup only leaves a stale blob; pruneTo sweeps it later.
      }
    },
    async pendingIds() {
      try {
        const keys = await withStore<IDBValidKey[]>("readonly", (store) => store.getAllKeys());
        return keys.filter((key): key is string => typeof key === "string");
      } catch {
        return [];
      }
    },
  };
}

/** IndexedDB where available, memory otherwise. */
export function createPhotoBlobStore(): PhotoBlobStoreCapability {
  return isIndexedDbAvailable() ? createIndexedDbPhotoStore() : createMemoryPhotoBlobStore();
}

/**
 * Drop staged bytes that are no longer needed.
 *
 * Called after each successful upload and when a capture completes. Without
 * this, a driver's device accumulates every photo they have ever taken —
 * IndexedDB has no size cap comparable to DeviceStorage's, so nothing else
 * would ever evict them.
 */
export async function pruneTo(
  store: PhotoBlobStoreCapability,
  keepIds: readonly string[]
): Promise<void> {
  const keep = new Set(keepIds);
  const present = await store.pendingIds();
  await Promise.all(present.filter((id) => !keep.has(id)).map((id) => store.remove(id)));
}
