import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  authorized: vi.fn(), request: vi.fn(), execute: vi.fn(), after: vi.fn(), capture: vi.fn(),
}));
vi.mock("next/server", async (original) => ({
  ...await original<typeof import("next/server")>(), after: mocks.after,
}));
vi.mock("@/lib/cron-auth", () => ({ isCronJobRequestAuthorized: mocks.authorized }));
vi.mock("@/lib/observe", () => ({ captureError: mocks.capture }));
vi.mock("@/lib/inbox/tick-dispatch-state", () => ({ requestInboxTick: mocks.request }));
vi.mock("@/lib/inbox/tick-dispatch", () => ({ executeInboxTick: mocks.execute }));
import { GET } from "./route";

const receipt = {
  runId: "queued-receipt", status: "queued", failure: null, finishedAt: null,
};
const request = () => new NextRequest("https://test.example/api/cron/tick");

beforeEach(() => {
  vi.resetAllMocks();
  mocks.authorized.mockReturnValue(true);
  mocks.request.mockResolvedValue(receipt);
});

describe("free-plan Inbox tick dispatch", () => {
  it("responds after durable acceptance without waiting for the long-running worker", async () => {
    let finish!: () => void;
    mocks.execute.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    const response = await GET(request());
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({
      accepted: true, state: "queued", runId: "queued-receipt",
      previousFailure: null, completedAt: null,
    });
    expect(mocks.execute).not.toHaveBeenCalled();
    const callback = mocks.after.mock.calls[0][0] as () => Promise<void>;
    const work = callback();
    expect(mocks.execute).toHaveBeenCalledOnce();
    let completed = false;
    void work.then(() => { completed = true; });
    await Promise.resolve();
    expect(completed).toBe(false);
    finish();
    await work;
    expect(completed).toBe(true);
  });

  it("enforces authentication before durable or background work", async () => {
    mocks.authorized.mockReturnValue(false);
    expect((await GET(request())).status).toBe(401);
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("never acknowledges a dispatch whose persistence failed", async () => {
    mocks.request.mockRejectedValue(new Error("database unavailable"));
    expect((await GET(request())).status).toBe(503);
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("retries prior failed work while keeping its failure visible to cron-job.org", async () => {
    mocks.request.mockResolvedValue({ ...receipt, failure: "worker_failed" });
    const response = await GET(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ accepted: true, previousFailure: "worker_failed" });
    expect(mocks.after).toHaveBeenCalledOnce();
  });

  it.each([["running", 202], ["completed", 200]] as const)(
    "does not start a second callback for %s work", async (status, httpStatus) => {
      mocks.request.mockResolvedValue({ ...receipt, status });
      expect((await GET(request())).status).toBe(httpStatus);
      expect(mocks.after).not.toHaveBeenCalled();
    },
  );

  it("reports an unavailable after lifecycle instead of claiming the worker was scheduled", async () => {
    mocks.after.mockImplementation(() => { throw new Error("after unavailable"); });
    expect((await GET(request())).status).toBe(503);
    expect(mocks.execute).not.toHaveBeenCalled();
  });
});
