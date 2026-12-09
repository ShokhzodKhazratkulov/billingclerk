import { beforeEach, describe, expect, it } from "vitest";
import {
  CLAIM_INVOICE_KEY,
  OLD,
  ORG_ID,
  SHA256,
  STALE_NOW,
  claimInvoiceReceiptedKeys,
  cursorRows,
  deleteDocument,
  makeStale,
  resetStorageWriteIntentFixture,
  tx,
} from "../../tests/helpers/storage-write-intent-fixture";
import {
  CLAIM_REPAIR_INVOICE_WRITE_INTENT_PREFIX,
  STORAGE_WRITE_INTENT_QUARANTINE_PREFIX,
  createStorageCleanupIntentInTx,
  createStorageWriteIntent,
  reconcileStorageWriteIntents,
  storageWriteIntentCursorKey,
} from "./storage-write-intent";

beforeEach(() => {
  resetStorageWriteIntentFixture();
});

describe("claim repair-invoice storage write intents", () => {
  it("removes an orphaned PUT through its own receipt surface", async () => {
    await createStorageWriteIntent({
      orgId: ORG_ID,
      key: CLAIM_INVOICE_KEY,
      sha256: SHA256,
      surface: "claim-repair-invoice",
    });
    expect(cursorRows[0].key).toMatch(
      new RegExp(`^${CLAIM_REPAIR_INVOICE_WRITE_INTENT_PREFIX}`)
    );
    expect(JSON.parse(cursorRows[0].value)).toEqual({
      version: 2,
      surface: "claim-repair-invoice",
      operation: "put",
      key: CLAIM_INVOICE_KEY,
      sha256: SHA256,
    });
    makeStale();

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
    });

    expect(deleteDocument).toHaveBeenCalledWith(
      CLAIM_INVOICE_KEY,
      expect.any(AbortSignal)
    );
    expect(result.cleaned).toBe(1);
    expect(result.failed).toBe(0);
    expect(cursorRows).toHaveLength(0);
  });

  it("preserves a live invoice and clears its stale PUT intent", async () => {
    await createStorageWriteIntent({
      orgId: ORG_ID,
      key: CLAIM_INVOICE_KEY,
      sha256: SHA256,
      surface: "claim-repair-invoice",
    });
    claimInvoiceReceiptedKeys.add(`${ORG_ID}:${CLAIM_INVOICE_KEY}`);
    makeStale();

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
    });

    expect(deleteDocument).not.toHaveBeenCalled();
    expect(result.receipted).toBe(1);
    expect(cursorRows).toHaveLength(0);
  });

  it("does not delete a replaced invoice while another same-org link still receipts it", async () => {
    await createStorageCleanupIntentInTx(tx as never, {
      orgId: ORG_ID,
      key: CLAIM_INVOICE_KEY,
      surface: "claim-repair-invoice",
    });
    claimInvoiceReceiptedKeys.add(`${ORG_ID}:${CLAIM_INVOICE_KEY}`);
    makeStale();

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
    });

    expect(deleteDocument).not.toHaveBeenCalled();
    expect(result.receipted).toBe(1);
    expect(cursorRows).toHaveLength(0);
  });

  it("deletes and clears a replaced invoice once no link receipts it", async () => {
    await createStorageCleanupIntentInTx(tx as never, {
      orgId: ORG_ID,
      key: CLAIM_INVOICE_KEY,
      surface: "claim-repair-invoice",
    });
    expect(JSON.parse(cursorRows[0].value)).toEqual({
      version: 2,
      surface: "claim-repair-invoice",
      operation: "delete",
      key: CLAIM_INVOICE_KEY,
      sha256: null,
    });
    makeStale();

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
    });

    expect(deleteDocument).toHaveBeenCalledWith(
      CLAIM_INVOICE_KEY,
      expect.any(AbortSignal)
    );
    expect(result.cleaned).toBe(1);
    expect(cursorRows).toHaveLength(0);
  });

  it("quarantines a cross-org intent without granting delete authority", async () => {
    const foreignKey =
      "documents/claims/org-b/2026/08/private-invoice.pdf";
    cursorRows.push({
      id: "cursor-foreign-claim-invoice",
      orgId: ORG_ID,
      key: storageWriteIntentCursorKey(
        foreignKey,
        "claim-repair-invoice"
      ),
      value: JSON.stringify({
        version: 2,
        surface: "claim-repair-invoice",
        operation: "delete",
        key: foreignKey,
        sha256: null,
      }),
      updatedAt: OLD,
    });

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
    });

    expect(deleteDocument).not.toHaveBeenCalled();
    expect(result.failed).toBe(1);
    expect(cursorRows[0].key).toBe(
      `${STORAGE_WRITE_INTENT_QUARANTINE_PREFIX}cursor-foreign-claim-invoice`
    );
  });
});
