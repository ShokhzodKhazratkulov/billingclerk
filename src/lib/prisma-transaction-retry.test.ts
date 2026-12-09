import { describe, expect, it, vi } from "vitest";
import { retryTransactionStart } from "./prisma-transaction-retry";

function acquisitionFailure() {
  return Object.assign(new Error(
    "Transaction API error: Unable to start a transaction in the given time."
  ), { code: "P2028" });
}

describe("transaction acquisition recovery", () => {
  it("recovers before the callback starts, without replaying application work", async () => {
    const work = vi.fn();
    const start = vi.fn(async (markStarted: () => void) => {
      markStarted();
      work();
      return "committed";
    }).mockRejectedValueOnce(acquisitionFailure());
    await expect(retryTransactionStart(start)).resolves.toBe("committed");
    expect(start).toHaveBeenCalledTimes(2);
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("surfaces persistent acquisition failure after three attempts", async () => {
    const error = acquisitionFailure();
    const start = vi.fn().mockRejectedValue(error);
    await expect(retryTransactionStart(start)).rejects.toBe(error);
    expect(start).toHaveBeenCalledTimes(3);
  });

  it("never retries a callback or commit failure, even with the same error text", async () => {
    const error = acquisitionFailure();
    const start = vi.fn(async (markStarted: () => void) => {
      markStarted();
      throw error;
    });
    await expect(retryTransactionStart(start)).rejects.toBe(error);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it.each([
    Object.assign(new Error("Transaction already closed: expired transaction"), { code: "P2028" }),
    Object.assign(new Error("Unable to start a transaction in the given time."), { code: "P1000" }),
    new Error("Connection refused"),
    null,
  ])("does not retry unrelated failures (%s)", async (error) => {
    const start = vi.fn().mockRejectedValue(error);
    await expect(retryTransactionStart(start)).rejects.toBe(error);
    expect(start).toHaveBeenCalledTimes(1);
  });
});
