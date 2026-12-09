import { beforeEach, describe, expect, it } from "vitest";
import {
  OLD,
  ORG_ID,
  OBJECT_KEY,
  ROADSIDE_KEY,
  SHA256,
  STALE_NOW,
  captureError,
  cursorRows,
  deleteDocument,
  makeStale,
  receiptedKeys,
  resetStorageWriteIntentFixture,
  roadsideReceiptedKeys,
  tx,
} from "../../tests/helpers/storage-write-intent-fixture";

import {
  ROADSIDE_REPORT_WRITE_INTENT_PREFIX,
  STORAGE_WRITE_INTENT_PREFIX,
  STORAGE_WRITE_INTENT_QUARANTINE_PREFIX,
  createStorageCleanupIntentInTx,
  createStorageWriteIntent,
  reconcileStorageWriteIntents,
  resolveStorageWriteIntentInTx,
  storageWriteIntentCursorKey,
} from "./storage-write-intent";

beforeEach(() => {
  resetStorageWriteIntentFixture();
});

describe("durable storage write intents", () => {
  it("persists an exact tenant key and resolves it in the receipt transaction", async () => {
    await createStorageWriteIntent({
      orgId: ORG_ID,
      key: OBJECT_KEY,
      sha256: SHA256,
    });

    expect(cursorRows).toHaveLength(1);
    expect(cursorRows[0].key).toBe(storageWriteIntentCursorKey(OBJECT_KEY));
    expect(JSON.parse(cursorRows[0].value)).toEqual({
      version: 1,
      key: OBJECT_KEY,
      sha256: SHA256,
    });

    await resolveStorageWriteIntentInTx(
      tx as never,
      ORG_ID,
      OBJECT_KEY
    );
    expect(cursorRows).toHaveLength(0);
  });

  it("removes a late remote commit from an unresolved stale intent", async () => {
    await createStorageWriteIntent({
      orgId: ORG_ID,
      key: OBJECT_KEY,
      sha256: SHA256,
    });
    makeStale();

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
      limit: 2,
    });

    expect(deleteDocument).toHaveBeenCalledWith(
      OBJECT_KEY,
      expect.any(AbortSignal)
    );
    expect(result).toEqual({
      scanned: 1,
      cleaned: 1,
      receipted: 0,
      failed: 0,
      deadlineReached: false,
    });
    expect(cursorRows).toHaveLength(0);
  });

  it("keeps version-1 document intents deploy-compatible", async () => {
    cursorRows.push({
      id: "cursor-v1",
      orgId: ORG_ID,
      key: storageWriteIntentCursorKey(OBJECT_KEY),
      value: JSON.stringify({ version: 1, key: OBJECT_KEY, sha256: SHA256 }),
      updatedAt: OLD,
    });

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
    });

    expect(deleteDocument).toHaveBeenCalledWith(
      OBJECT_KEY,
      expect.any(AbortSignal)
    );
    expect(result.cleaned).toBe(1);
    expect(cursorRows).toHaveLength(0);
  });

  it("deletes an orphaned roadside v1 intent written under the legacy generic prefix", async () => {
    cursorRows.push({
      id: "cursor-legacy-roadside-orphan",
      orgId: ORG_ID,
      key: storageWriteIntentCursorKey(ROADSIDE_KEY),
      value: JSON.stringify({
        version: 1,
        key: ROADSIDE_KEY,
        sha256: SHA256,
      }),
      updatedAt: OLD,
    });

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
    });

    expect(deleteDocument).toHaveBeenCalledWith(
      ROADSIDE_KEY,
      expect.any(AbortSignal)
    );
    expect(result.cleaned).toBe(1);
    expect(result.failed).toBe(0);
    expect(cursorRows).toHaveLength(0);
  });

  it("preserves a live report referenced by a legacy roadside v1 intent", async () => {
    cursorRows.push({
      id: "cursor-legacy-roadside-receipt",
      orgId: ORG_ID,
      key: storageWriteIntentCursorKey(ROADSIDE_KEY),
      value: JSON.stringify({
        version: 1,
        key: ROADSIDE_KEY,
        sha256: SHA256,
      }),
      updatedAt: OLD,
    });
    roadsideReceiptedKeys.add(`${ORG_ID}:${ROADSIDE_KEY}`);

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
    });

    expect(deleteDocument).not.toHaveBeenCalled();
    expect(result.receipted).toBe(1);
    expect(result.failed).toBe(0);
    expect(cursorRows).toHaveLength(0);
  });

  it("clears an intent without deleting an object that has a Document receipt", async () => {
    await createStorageWriteIntent({
      orgId: ORG_ID,
      key: OBJECT_KEY,
      sha256: SHA256,
    });
    receiptedKeys.add(`${ORG_ID}:${OBJECT_KEY}`);
    makeStale();

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
    });

    expect(deleteDocument).not.toHaveBeenCalled();
    expect(result.receipted).toBe(1);
    expect(cursorRows).toHaveLength(0);
  });

  it("removes a late roadside-report PUT through its surface namespace", async () => {
    await createStorageWriteIntent({
      orgId: ORG_ID,
      key: ROADSIDE_KEY,
      sha256: SHA256,
      surface: "roadside-report",
    });
    expect(cursorRows[0].key).toBe(
      storageWriteIntentCursorKey(ROADSIDE_KEY, "roadside-report")
    );
    expect(cursorRows[0].key).toMatch(
      new RegExp(`^${ROADSIDE_REPORT_WRITE_INTENT_PREFIX}`)
    );
    expect(cursorRows[0].key).not.toMatch(
      new RegExp(`^${STORAGE_WRITE_INTENT_PREFIX}`)
    );
    // Rollback contract: new Document writes retain the exact v1 payload the
    // previous deploy understands; the new roadside prefix is invisible to
    // that old reader instead of being quarantined by it.
    expect(JSON.parse(cursorRows[0].value)).toEqual({
      version: 2,
      surface: "roadside-report",
      operation: "put",
      key: ROADSIDE_KEY,
      sha256: SHA256,
    });
    makeStale();

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
    });

    expect(deleteDocument).toHaveBeenCalledWith(
      ROADSIDE_KEY,
      expect.any(AbortSignal)
    );
    expect(result).toEqual({
      scanned: 1,
      cleaned: 1,
      receipted: 0,
      failed: 0,
      deadlineReached: false,
    });
    expect(cursorRows).toHaveLength(0);
  });

  it("clears a roadside intent without deleting a report that has a live inspection pointer", async () => {
    await createStorageWriteIntent({
      orgId: ORG_ID,
      key: ROADSIDE_KEY,
      sha256: SHA256,
      surface: "roadside-report",
    });
    expect(cursorRows[0].key).toMatch(
      new RegExp(`^${ROADSIDE_REPORT_WRITE_INTENT_PREFIX}`)
    );
    roadsideReceiptedKeys.add(`${ORG_ID}:${ROADSIDE_KEY}`);
    makeStale();

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
    });

    expect(deleteDocument).not.toHaveBeenCalled();
    expect(result.receipted).toBe(1);
    expect(cursorRows).toHaveLength(0);
  });

  it("durably retries deletion of a replaced roadside report", async () => {
    await createStorageCleanupIntentInTx(tx as never, {
      orgId: ORG_ID,
      key: ROADSIDE_KEY,
      surface: "roadside-report",
    });
    expect(JSON.parse(cursorRows[0].value)).toEqual({
      version: 2,
      surface: "roadside-report",
      operation: "delete",
      key: ROADSIDE_KEY,
      sha256: null,
    });
    makeStale();

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
    });

    expect(deleteDocument).toHaveBeenCalledWith(
      ROADSIDE_KEY,
      expect.any(AbortSignal)
    );
    expect(result.cleaned).toBe(1);
    expect(cursorRows).toHaveLength(0);
  });

  it("does not delete a shared report when a second same-org inspection still receipts the replaced key", async () => {
    await createStorageCleanupIntentInTx(tx as never, {
      orgId: ORG_ID,
      key: ROADSIDE_KEY,
      surface: "roadside-report",
    });
    // Models inspection A having replaced ROADSIDE_KEY while inspection B
    // still points to the same non-unique reportFileKey.
    roadsideReceiptedKeys.add(`${ORG_ID}:${ROADSIDE_KEY}`);
    makeStale();

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
    });

    expect(deleteDocument).not.toHaveBeenCalled();
    expect(result.receipted).toBe(1);
    expect(cursorRows).toHaveLength(0);
  });

  it("does not erase an identically refreshed cleanup intent after a stale receipt lookup", async () => {
    await createStorageCleanupIntentInTx(tx as never, {
      orgId: ORG_ID,
      key: ROADSIDE_KEY,
      surface: "roadside-report",
    });
    roadsideReceiptedKeys.add(`${ORG_ID}:${ROADSIDE_KEY}`);
    makeStale();
    const originalValue = cursorRows[0].value;
    tx.roadsideInspection.findFirst.mockImplementationOnce(async () => {
      // Models another replacement upserting the deterministic, byte-identical
      // cleanup value after this sweep selected its stale snapshot.
      cursorRows[0].value = originalValue;
      cursorRows[0].updatedAt = new Date("2026-08-14T17:59:00.000Z");
      return { id: "roadside-shared-receipt" };
    });

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
    });

    expect(deleteDocument).not.toHaveBeenCalled();
    expect(result.receipted).toBe(1);
    expect(cursorRows).toHaveLength(1);
    expect(cursorRows[0]).toMatchObject({
      key: storageWriteIntentCursorKey(ROADSIDE_KEY, "roadside-report"),
      value: originalValue,
      updatedAt: new Date("2026-08-14T17:59:00.000Z"),
    });
  });

  it("keeps a failed delete durable for a later retry", async () => {
    await createStorageWriteIntent({
      orgId: ORG_ID,
      key: OBJECT_KEY,
      sha256: SHA256,
    });
    makeStale();
    deleteDocument.mockRejectedValue(new Error("R2 unavailable"));

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
    });

    expect(result.failed).toBe(1);
    expect(result.deadlineReached).toBe(false);
    expect(cursorRows[0].key).toMatch(
      new RegExp(`^${STORAGE_WRITE_INTENT_PREFIX}`)
    );
    expect(cursorRows[0].updatedAt).toEqual(STALE_NOW);
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ scope: "storage.intent.cleanup_failed" })
    );
  });

  it("quarantines malformed tenant state without starving a valid intent", async () => {
    cursorRows.push({
      id: "cursor-invalid",
      orgId: ORG_ID,
      key: `${STORAGE_WRITE_INTENT_PREFIX}invalid`,
      value: "not-json",
      updatedAt: new Date("2026-08-14T16:00:00.000Z"),
    });
    await createStorageWriteIntent({
      orgId: ORG_ID,
      key: OBJECT_KEY,
      sha256: SHA256,
    });
    makeStale();

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
      limit: 2,
    });

    expect(result).toEqual({
      scanned: 2,
      cleaned: 1,
      receipted: 0,
      failed: 1,
      deadlineReached: false,
    });
    expect(cursorRows).toHaveLength(1);
    expect(cursorRows[0].key).toBe(
      `${STORAGE_WRITE_INTENT_QUARANTINE_PREFIX}cursor-invalid`
    );
  });

  it("quarantines a cursor-hash/payload-key mismatch without deleting either same-tenant object", async () => {
    const substitutedKey = "documents/org-a/2026/08/substituted.pdf";
    cursorRows.push({
      id: "cursor-unbound",
      orgId: ORG_ID,
      key: storageWriteIntentCursorKey(OBJECT_KEY),
      value: JSON.stringify({
        version: 1,
        key: substitutedKey,
        sha256: SHA256,
      }),
      updatedAt: OLD,
    });

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
    });

    expect(deleteDocument).not.toHaveBeenCalled();
    expect(result).toEqual({
      scanned: 1,
      cleaned: 0,
      receipted: 0,
      failed: 1,
      deadlineReached: false,
    });
    expect(cursorRows[0].key).toBe(
      `${STORAGE_WRITE_INTENT_QUARANTINE_PREFIX}cursor-unbound`
    );
    expect(captureError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ scope: "storage.intent.invalid" })
    );
  });
});
