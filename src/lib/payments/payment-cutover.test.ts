import { describe, expect, it, vi } from "vitest";
import {
  assertCanonicalPaymentWritesEnabledTx,
  authorizeCanonicalPaymentWriteTx,
} from "./payment-post-support";
import { selectLegacyCatchupReceivedDate } from "./payment-cutover";

describe("ACC-1 canonical writer cutover gate", () => {
  it("fails closed in every process until the database gate is enabled", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce([{ enabled: false }])
      .mockResolvedValueOnce([{ enabled: true }]);
    const tx = { $queryRawUnsafe: query } as never;

    await expect(assertCanonicalPaymentWritesEnabledTx(tx))
      .rejects.toMatchObject({ reason: "cutover_pending" });
    await expect(assertCanonicalPaymentWritesEnabledTx(tx)).resolves.toBeUndefined();
  });

  it("marks the transaction only after observing the enabled gate", async () => {
    const execute = vi.fn();
    const disabled = {
      $queryRawUnsafe: vi.fn().mockResolvedValue([{ enabled: false }]),
      $executeRawUnsafe: execute,
    } as never;
    await expect(authorizeCanonicalPaymentWriteTx(disabled))
      .rejects.toMatchObject({ reason: "cutover_pending" });
    expect(execute).not.toHaveBeenCalled();

    const enabled = {
      $queryRawUnsafe: vi.fn().mockResolvedValue([{ enabled: true }]),
      $executeRawUnsafe: execute,
    } as never;
    await expect(authorizeCanonicalPaymentWriteTx(enabled)).resolves.toBeUndefined();
    expect(execute).toHaveBeenCalledWith("SET LOCAL app.acc1_canonical_write = 'on'");
  });
});

describe("selectLegacyCatchupReceivedDate", () => {
  it("prefers paidDate and falls back to the latest locked legacy receipt", () => {
    const paidDate = new Date("2026-08-31T12:00:00.000Z");
    const older = new Date("2026-08-29T12:00:00.000Z");
    const latest = new Date("2026-08-30T12:00:00.000Z");
    expect(selectLegacyCatchupReceivedDate(paidDate, [{ receivedDate: latest }]))
      .toBe(paidDate);
    expect(selectLegacyCatchupReceivedDate(null, [
      { receivedDate: older },
      { receivedDate: latest },
    ])).toBe(latest);
    expect(selectLegacyCatchupReceivedDate(null, [])).toBeNull();
  });
});
