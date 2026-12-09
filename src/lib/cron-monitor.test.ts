import { beforeEach, describe, expect, it, vi } from "vitest";

const captureCheckIn = vi.fn();
vi.mock("@sentry/nextjs", () => ({
  captureCheckIn: (...args: unknown[]) => captureCheckIn(...args),
}));

import { monitorCron } from "./cron-monitor";

beforeEach(() => {
  vi.restoreAllMocks();
  captureCheckIn.mockReset().mockReturnValue("check-in-1");
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("monitorCron", () => {
  it("pairs in_progress and ok with duration and aggregate summary data", async () => {
    vi.spyOn(Date, "now").mockReturnValueOnce(1_000).mockReturnValueOnce(2_500);

    const result = await monitorCron("/api/cron/example", async () => ({
      result: "done",
      summary: { processed: 4, skipped: false },
    }));

    expect(result).toBe("done");
    expect(captureCheckIn).toHaveBeenNthCalledWith(1, {
      monitorSlug: "/api/cron/example",
      status: "in_progress",
    }, undefined);
    expect(captureCheckIn).toHaveBeenNthCalledWith(2, {
      monitorSlug: "/api/cron/example",
      status: "ok",
      checkInId: "check-in-1",
      duration: 1.5,
    }, undefined);
    expect(console.info).toHaveBeenCalledWith(
      expect.stringContaining('"summary":{"processed":4,"skipped":false}')
    );
  });

  it("upserts the declared schedule for repository-owned monitors", async () => {
    await monitorCron("billing", async () => ({
      result: "done",
      summary: { processed: 1 },
    }));

    expect(captureCheckIn).toHaveBeenNthCalledWith(
      1,
      { monitorSlug: "billing", status: "in_progress" },
      {
        schedule: { type: "crontab", value: "0 8 * * *" },
        checkinMargin: 15,
        maxRuntime: 5,
        timezone: "UTC",
      }
    );
  });

  it("monitors actual tick completion on the external ten-minute cadence", async () => {
    await monitorCron("tick", async () => ({ result: undefined, summary: { failed: 0 } }));

    expect(captureCheckIn).toHaveBeenNthCalledWith(
      1,
      { monitorSlug: "tick", status: "in_progress" },
      {
        schedule: { type: "crontab", value: "*/10 * * * *" },
        checkinMargin: 5,
        maxRuntime: 5,
        timezone: "UTC",
      }
    );
  });

  it("declares the daily Gmail watch-renewal schedule", async () => {
    await monitorCron("gmail-watch-renewal", async () => ({
      result: "done",
      summary: { renewed: 1 },
    }));

    expect(captureCheckIn).toHaveBeenNthCalledWith(
      1,
      { monitorSlug: "gmail-watch-renewal", status: "in_progress" },
      {
        schedule: { type: "crontab", value: "0 5 * * *" },
        checkinMargin: 15,
        maxRuntime: 5,
        timezone: "UTC",
      }
    );
  });

  it("declares the external cron-job.org storage-intent cadence", async () => {
    await monitorCron("storage-intents", async () => ({
      result: "done",
      summary: { scanned: 1 },
    }));

    expect(captureCheckIn).toHaveBeenNthCalledWith(
      1,
      { monitorSlug: "storage-intents", status: "in_progress" },
      {
        schedule: { type: "crontab", value: "*/15 * * * *" },
        checkinMargin: 5,
        maxRuntime: 1,
        timezone: "UTC",
      }
    );
  });

  it("reports a thrown execution as error and rethrows the original error", async () => {
    vi.spyOn(Date, "now").mockReturnValueOnce(5_000).mockReturnValueOnce(5_250);
    const failure = new Error("worker failed");

    await expect(
      monitorCron("/api/cron/example", async () => {
        throw failure;
      })
    ).rejects.toBe(failure);

    expect(captureCheckIn).toHaveBeenNthCalledWith(2, {
      monitorSlug: "/api/cron/example",
      status: "error",
      checkInId: "check-in-1",
      duration: 0.25,
    }, undefined);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('"level":"error"')
    );
  });

  it("reports explicit partial failures and 5xx responses as error", async () => {
    await monitorCron("/api/cron/partial", async () => ({
      result: new Response(null, { status: 200 }),
      failed: true,
      summary: { failed: 1 },
    }));
    await monitorCron("/api/cron/server-error", async () => ({
      result: new Response(null, { status: 503 }),
      summary: { failed: true },
    }));

    expect(captureCheckIn.mock.calls[1][0]).toMatchObject({ status: "error" });
    expect(captureCheckIn.mock.calls[3][0]).toMatchObject({ status: "error" });
  });

  it("does not let a Sentry failure stop the cron business callback", async () => {
    captureCheckIn.mockImplementation(() => {
      throw new Error("Sentry unavailable");
    });
    const execute = vi.fn().mockResolvedValue({
      result: "still-ran",
      summary: { processed: 1 },
    });

    await expect(monitorCron("/api/cron/example", execute)).resolves.toBe(
      "still-ran"
    );
    expect(execute).toHaveBeenCalledOnce();
  });
});
