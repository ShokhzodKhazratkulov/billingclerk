/**
 * The staging store's contract, exercised through a fake IndexedDB.
 *
 * The property that matters: every failure path degrades to the OLD behaviour
 * (bytes in memory only) instead of throwing. A driver at a pickup must never
 * be blocked by a storage error.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createIndexedDbPhotoStore,
  createPhotoBlobStore,
  isIndexedDbAvailable,
  pruneTo,
} from "@/lib/tma/platform/indexeddb-photo-store";
import { createMemoryPhotoBlobStore } from "@/lib/tma/platform/telegram-storage";

type RequestShape = { onsuccess?: () => void; onerror?: () => void; result?: unknown; error?: unknown };

/** Minimal in-memory IndexedDB good enough for the access patterns used here. */
function installFakeIndexedDb(options: { failOn?: "open" | "write" | "read" } = {}) {
  const data = new Map<string, Blob>();

  const settle = (request: RequestShape, ok: boolean) => {
    queueMicrotask(() => (ok ? request.onsuccess?.() : request.onerror?.()));
    return request;
  };

  const store = {
    put(value: Blob, key: string) {
      const request: RequestShape = {};
      if (options.failOn === "write") {
        request.error = new Error("write failed");
        return settle(request, false);
      }
      data.set(key, value);
      return settle(request, true);
    },
    get(key: string) {
      const request: RequestShape = {};
      if (options.failOn === "read") {
        request.error = new Error("read failed");
        return settle(request, false);
      }
      request.result = data.get(key);
      return settle(request, true);
    },
    delete(key: string) {
      const request: RequestShape = {};
      data.delete(key);
      return settle(request, true);
    },
    getAllKeys() {
      const request: RequestShape = {};
      if (options.failOn === "read") {
        request.error = new Error("read failed");
        return settle(request, false);
      }
      request.result = [...data.keys()];
      return settle(request, true);
    },
  };

  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => store,
    transaction: () => ({ objectStore: () => store }),
    close: vi.fn(),
  };

  (globalThis as unknown as { indexedDB: unknown }).indexedDB = {
    open() {
      const request: RequestShape & { onupgradeneeded?: () => void; onblocked?: () => void } = {};
      queueMicrotask(() => {
        if (options.failOn === "open") {
          request.error = new Error("open failed");
          request.onerror?.();
          return;
        }
        request.result = db;
        request.onsuccess?.();
      });
      return request;
    },
  };

  return { data };
}

afterEach(() => {
  delete (globalThis as unknown as { indexedDB?: unknown }).indexedDB;
  vi.restoreAllMocks();
});

describe("createIndexedDbPhotoStore", () => {
  it("round-trips bytes and reports pending ids", async () => {
    installFakeIndexedDb();
    const store = createIndexedDbPhotoStore();
    const blob = new Blob(["front"], { type: "image/jpeg" });

    await store.put("p1", blob);
    await expect(store.get("p1")).resolves.toBe(blob);
    await expect(store.pendingIds()).resolves.toEqual(["p1"]);

    await store.remove("p1");
    await expect(store.get("p1")).resolves.toBeNull();
    await expect(store.pendingIds()).resolves.toEqual([]);
  });

  it("returns null for an id it never stored", async () => {
    installFakeIndexedDb();
    await expect(createIndexedDbPhotoStore().get("ghost")).resolves.toBeNull();
  });

  it("reports the backend so the handoff matrix can state what served", () => {
    installFakeIndexedDb();
    expect(createIndexedDbPhotoStore().backend).toBe("indexeddb");
  });
});

describe("degradation", () => {
  it("does not throw when the database cannot be opened", async () => {
    installFakeIndexedDb({ failOn: "open" });
    const store = createIndexedDbPhotoStore();
    // Every path resolves — the capture flow proceeds on the caller's in-memory
    // blob, which is exactly the pre-existing behaviour.
    await expect(store.put("p1", new Blob(["x"]))).resolves.toBeUndefined();
    await expect(store.get("p1")).resolves.toBeNull();
    await expect(store.remove("p1")).resolves.toBeUndefined();
    await expect(store.pendingIds()).resolves.toEqual([]);
  });

  it("does not throw when a write fails", async () => {
    installFakeIndexedDb({ failOn: "write" });
    await expect(createIndexedDbPhotoStore().put("p1", new Blob(["x"]))).resolves.toBeUndefined();
  });

  it("does not throw when a read fails", async () => {
    installFakeIndexedDb({ failOn: "read" });
    const store = createIndexedDbPhotoStore();
    await expect(store.get("p1")).resolves.toBeNull();
    await expect(store.pendingIds()).resolves.toEqual([]);
  });
});

describe("createPhotoBlobStore", () => {
  it("uses IndexedDB when available", () => {
    installFakeIndexedDb();
    expect(isIndexedDbAvailable()).toBe(true);
    expect(createPhotoBlobStore().backend).toBe("indexeddb");
  });

  it("falls back to memory where IndexedDB is absent", () => {
    expect(isIndexedDbAvailable()).toBe(false);
    const store = createPhotoBlobStore();
    expect(store.backend).toBe("memory");
    // isSupported=false is the signal that bytes are NOT durable here.
    expect(store.isSupported).toBe(false);
  });
});

describe("pruneTo", () => {
  it("drops staged bytes that are no longer needed", async () => {
    installFakeIndexedDb();
    const store = createIndexedDbPhotoStore();
    await store.put("p1", new Blob(["a"]));
    await store.put("p2", new Blob(["b"]));
    await store.put("p3", new Blob(["c"]));

    await pruneTo(store, ["p2"]);

    await expect(store.pendingIds()).resolves.toEqual(["p2"]);
  });

  it("keeps everything when every id is still needed", async () => {
    installFakeIndexedDb();
    const store = createIndexedDbPhotoStore();
    await store.put("p1", new Blob(["a"]));
    await store.put("p2", new Blob(["b"]));

    await pruneTo(store, ["p1", "p2"]);

    await expect(store.pendingIds()).resolves.toEqual(["p1", "p2"]);
  });

  it("clears the store when nothing is needed", async () => {
    installFakeIndexedDb();
    const store = createIndexedDbPhotoStore();
    await store.put("p1", new Blob(["a"]));

    await pruneTo(store, []);

    await expect(store.pendingIds()).resolves.toEqual([]);
  });

  it("works against the memory backend too", async () => {
    const store = createMemoryPhotoBlobStore();
    await store.put("p1", new Blob(["a"]));
    await store.put("p2", new Blob(["b"]));
    await pruneTo(store, ["p1"]);
    await expect(store.pendingIds()).resolves.toEqual(["p1"]);
  });
});
