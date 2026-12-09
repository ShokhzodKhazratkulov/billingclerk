import { beforeEach, describe, expect, it } from "vitest";
import {
  FACTOR_STAMP_KEY,
  OLD,
  ORG_ID,
  SHA256,
  STALE_NOW,
  cursorRows,
  deleteDocument,
  factorStampReceiptedKeys,
  resetStorageWriteIntentFixture,
  tx,
} from "../../tests/helpers/storage-write-intent-fixture";
import {
  FACTOR_NOA_STAMP_WRITE_INTENT_PREFIX,
  createStorageCleanupIntentInTx,
  createStorageWriteIntent,
  reconcileStorageWriteIntents,
} from "@/lib/storage-write-intent";

beforeEach(resetStorageWriteIntentFixture);

describe("factor NOA stamp storage intents", () => {
  it("uses a dedicated prefix and preserves an object receipted by Factor", async () => {
    await createStorageWriteIntent({
      orgId: ORG_ID,
      key: FACTOR_STAMP_KEY,
      sha256: SHA256,
      surface: "factor-noa-stamp",
    });
    expect(cursorRows[0].key).toMatch(
      new RegExp(`^${FACTOR_NOA_STAMP_WRITE_INTENT_PREFIX}`),
    );
    factorStampReceiptedKeys.add(`${ORG_ID}:${FACTOR_STAMP_KEY}`);
    cursorRows[0].updatedAt = OLD;

    const result = await reconcileStorageWriteIntents(ORG_ID, { now: STALE_NOW });
    expect(deleteDocument).not.toHaveBeenCalled();
    expect(result.receipted).toBe(1);
    expect(cursorRows).toHaveLength(0);
  });

  it("deletes an unreceipted late PUT and a replaced stamp only after the stale window", async () => {
    await createStorageCleanupIntentInTx(tx as never, {
      orgId: ORG_ID,
      key: FACTOR_STAMP_KEY,
      surface: "factor-noa-stamp",
    });
    cursorRows[0].updatedAt = OLD;
    const result = await reconcileStorageWriteIntents(ORG_ID, { now: STALE_NOW });
    expect(deleteDocument).toHaveBeenCalledWith(
      FACTOR_STAMP_KEY,
      expect.any(AbortSignal),
    );
    expect(result.cleaned).toBe(1);
  });

  it("quarantines a cross-tenant stamp without granting delete authority", async () => {
    await createStorageWriteIntent({
      orgId: ORG_ID,
      key: "documents/factors/org-b/2026/08/factor-noa-stamp.png",
      sha256: SHA256,
      surface: "factor-noa-stamp",
    });
    cursorRows[0].updatedAt = OLD;
    const result = await reconcileStorageWriteIntents(ORG_ID, { now: STALE_NOW });
    expect(deleteDocument).not.toHaveBeenCalled();
    expect(result.failed).toBe(1);
  });
});
