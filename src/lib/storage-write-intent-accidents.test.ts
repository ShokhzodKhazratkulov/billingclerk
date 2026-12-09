import { beforeEach, describe, expect, it } from "vitest";
import {
  ACCIDENT_REPORT_KEY,
  OLD,
  ORG_ID,
  SHA256,
  STALE_NOW,
  accidentReportReceiptedKeys,
  cursorRows,
  deleteDocument,
  resetStorageWriteIntentFixture,
} from "../../tests/helpers/storage-write-intent-fixture";
import {
  ACCIDENT_POLICE_REPORT_WRITE_INTENT_PREFIX,
  createStorageWriteIntent,
  reconcileStorageWriteIntents,
  storageWriteIntentCursorKey,
} from "./storage-write-intent";

beforeEach(resetStorageWriteIntentFixture);

describe("accident police-report storage intents", () => {
  it("uses a dedicated deploy-compatible prefix and ComplianceDocVersion receipt", async () => {
    await createStorageWriteIntent({
      orgId: ORG_ID,
      key: ACCIDENT_REPORT_KEY,
      sha256: SHA256,
      surface: "accident-police-report",
    });
    expect(cursorRows[0].key).toBe(
      storageWriteIntentCursorKey(
        ACCIDENT_REPORT_KEY,
        "accident-police-report"
      )
    );
    expect(cursorRows[0].key).toMatch(
      new RegExp(`^${ACCIDENT_POLICE_REPORT_WRITE_INTENT_PREFIX}`)
    );
    expect(JSON.parse(cursorRows[0].value)).toEqual({
      version: 2,
      surface: "accident-police-report",
      operation: "put",
      key: ACCIDENT_REPORT_KEY,
      sha256: SHA256,
    });

    accidentReportReceiptedKeys.add(`${ORG_ID}:${ACCIDENT_REPORT_KEY}`);
    cursorRows[0].updatedAt = OLD;
    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
    });

    expect(deleteDocument).not.toHaveBeenCalled();
    expect(result.receipted).toBe(1);
    expect(cursorRows).toHaveLength(0);
  });

  it("deletes an unreceipted late PUT after the stale window", async () => {
    await createStorageWriteIntent({
      orgId: ORG_ID,
      key: ACCIDENT_REPORT_KEY,
      sha256: SHA256,
      surface: "accident-police-report",
    });
    cursorRows[0].updatedAt = OLD;

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
    });

    expect(deleteDocument).toHaveBeenCalledWith(
      ACCIDENT_REPORT_KEY,
      expect.any(AbortSignal)
    );
    expect(result.cleaned).toBe(1);
    expect(cursorRows).toHaveLength(0);
  });

  it("quarantines a same-tenant key outside compliance-docs", async () => {
    const invalidKey = "documents/org-a/2026/08/not-compliance.pdf";
    cursorRows.push({
      id: "invalid-accident-report",
      orgId: ORG_ID,
      key: storageWriteIntentCursorKey(
        invalidKey,
        "accident-police-report"
      ),
      value: JSON.stringify({
        version: 2,
        surface: "accident-police-report",
        operation: "put",
        key: invalidKey,
        sha256: SHA256,
      }),
      updatedAt: OLD,
    });

    const result = await reconcileStorageWriteIntents(ORG_ID, {
      now: STALE_NOW,
    });

    expect(deleteDocument).not.toHaveBeenCalled();
    expect(result.failed).toBe(1);
  });
});
