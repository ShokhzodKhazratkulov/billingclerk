import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  claim: vi.fn(), finish: vi.fn(), run: vi.fn(), capture: vi.fn(), checkIn: vi.fn(), flush: vi.fn(),
}));
vi.mock("./tick-dispatch-state", () => ({ claimInboxTick: mocks.claim, finishInboxTick: mocks.finish }));
vi.mock("./tick", () => ({ runInboxTick: mocks.run, INBOX_TICK_BUDGET_MS: 240_000 }));
vi.mock("@/lib/observe", () => ({ captureError: mocks.capture }));
vi.mock("@sentry/nextjs", () => ({ captureCheckIn: mocks.checkIn, flush: mocks.flush }));
import { executeInboxTick } from "./tick-dispatch";

const result = () => ({
  orgs: 32, orgErrors: 0, orgsSkippedForDeadline: 0, runsSkippedForDeadline: 0,
  claimed: 1, lostRaces: 0, ran: 1, skipped: 0, failed: 0, budgetExhausted: 0,
  unsettled: 0, hookErrors: 0, wrapped: true, deadManPinged: true, results: [],
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.claim.mockResolvedValue(true);
  mocks.finish.mockResolvedValue(true);
  mocks.run.mockResolvedValue(result());
  mocks.checkIn.mockReturnValue("check-in");
  mocks.flush.mockResolvedValue(true);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("durable Inbox worker completion", () => {
  it("subtracts dispatch time from the work budget and settles before reporting success", async () => {
    vi.spyOn(Date, "now").mockReturnValue(10_000);
    await executeInboxTick("run-a", 1_000);
    expect(mocks.run).toHaveBeenCalledWith(expect.any(Date), { budgetMs: 231_000 });
    expect(mocks.finish).toHaveBeenCalledWith("run-a", false);
    expect(mocks.checkIn.mock.calls.at(-1)?.[0]).toMatchObject({ status: "ok" });
    expect(mocks.finish.mock.invocationCallOrder[0]).toBeLessThan(mocks.checkIn.mock.invocationCallOrder[1]);
  });

  it("does not execute or emit a successful completion when another worker owns the receipt", async () => {
    mocks.claim.mockResolvedValue(false);
    await executeInboxTick("run-a", Date.now());
    expect(mocks.run).not.toHaveBeenCalled();
    expect(mocks.checkIn).not.toHaveBeenCalled();
  });

  it("keeps the after-response lifetime open until completion telemetry is flushed", async () => {
    let release!: (flushed: boolean) => void;
    mocks.flush.mockImplementation(() => new Promise<boolean>((resolve) => { release = resolve; }));
    let finished = false;
    const worker = executeInboxTick("run-a", Date.now()).then(() => { finished = true; });
    await vi.waitFor(() => expect(mocks.flush).toHaveBeenCalledWith(2_000));
    expect(mocks.checkIn.mock.calls.at(-1)?.[0]).toMatchObject({ status: "ok" });
    expect(finished).toBe(false);
    release(true);
    await worker;
    expect(finished).toBe(true);
  });

  it("logs a transport failure without undoing the durable work result", async () => {
    mocks.flush.mockRejectedValue(new Error("monitor transport unavailable"));
    await expect(executeInboxTick("run-a", Date.now())).resolves.toBeUndefined();
    expect(mocks.finish).toHaveBeenCalledExactlyOnceWith("run-a", false);
    expect(console.error).toHaveBeenCalledWith(
      "[inbox-tick] completion telemetry flush failed", expect.any(Error),
    );
  });

  it.each([
    "orgErrors", "orgsSkippedForDeadline", "runsSkippedForDeadline", "failed",
    "budgetExhausted", "unsettled", "hookErrors",
  ])("persists and monitors a partial %s failure", async (field) => {
    mocks.run.mockResolvedValue({ ...result(), [field]: 1 });
    await executeInboxTick("run-a", Date.now());
    expect(mocks.finish).toHaveBeenCalledWith("run-a", true);
    expect(mocks.checkIn.mock.calls.at(-1)?.[0]).toMatchObject({ status: "error" });
  });

  it("records an engine exception as failed work", async () => {
    const failure = new Error("engine failed");
    mocks.run.mockRejectedValue(failure);
    await executeInboxTick("run-a", Date.now());
    expect(mocks.finish).toHaveBeenCalledWith("run-a", true);
    expect(mocks.checkIn.mock.calls.at(-1)?.[0]).toMatchObject({ status: "error" });
    expect(mocks.capture).toHaveBeenCalledWith(failure, { scope: "cron.inbox-tick.worker" });
  });

  it("keeps settlement failures visible and leaves the receipt available for recovery", async () => {
    mocks.finish.mockRejectedValue(new Error("database unavailable"));
    await executeInboxTick("run-a", Date.now());
    expect(mocks.checkIn.mock.calls.at(-1)?.[0]).toMatchObject({ status: "error" });
    expect(mocks.capture).toHaveBeenCalledTimes(2);
  });

  it("does not report success after losing the worker lease", async () => {
    mocks.finish.mockResolvedValue(false);
    await executeInboxTick("run-a", Date.now());
    expect(mocks.checkIn.mock.calls.at(-1)?.[0]).toMatchObject({ status: "error" });
    expect(mocks.capture).toHaveBeenCalledOnce();
  });
});
