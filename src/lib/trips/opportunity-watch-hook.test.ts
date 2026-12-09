import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ sweep: vi.fn() }));
vi.mock("./opportunity-watch-sweep", () => ({
  runTripOpportunityWatchSweep: mocks.sweep,
}));

import { inboxTickHooks } from "@/lib/inbox/tick-hooks";
import {
  TRIP_OPPORTUNITY_WATCH_HOOK_BUDGET_MS,
  TRIP_OPPORTUNITY_WATCH_HOOK_MAX_WATCHES,
  TRIP_OPPORTUNITY_WATCH_HOOK_NAME,
} from "./opportunity-watch-hook";

const now = new Date("2026-08-23T12:00:00.000Z");

beforeEach(() => {
  mocks.sweep.mockReset().mockResolvedValue({
    due: 1,
    claimed: 1,
    alertsCreated: 1,
    expired: 0,
    failed: 0,
    unsettled: 0,
    orgErrors: 0,
  });
});

describe("Trip opportunity tick hook", () => {
  it("is genuinely registered in the production tick registry", () => {
    expect(inboxTickHooks().map(({ name }) => name)).toContain(
      TRIP_OPPORTUNITY_WATCH_HOOK_NAME
    );
  });

  it("preserves Inbox latency when the paid-route envelope does not fit", async () => {
    const hook = inboxTickHooks().find(
      ({ name }) => name === TRIP_OPPORTUNITY_WATCH_HOOK_NAME
    );
    await hook?.run({
      orgId: "org-a",
      now,
      remainingMs: TRIP_OPPORTUNITY_WATCH_HOOK_BUDGET_MS - 1,
    });
    expect(mocks.sweep).not.toHaveBeenCalled();
  });

  it("runs a bounded multi-watch tenant fan-out in one tick slice", async () => {
    const hook = inboxTickHooks().find(
      ({ name }) => name === TRIP_OPPORTUNITY_WATCH_HOOK_NAME
    );
    await hook?.run({ orgId: "org-a", now, remainingMs: 120_000 });
    expect(mocks.sweep).toHaveBeenCalledWith(now, expect.objectContaining({
      onlyOrgId: "org-a",
      maxOrgs: 1,
      maxWatches: TRIP_OPPORTUNITY_WATCH_HOOK_MAX_WATCHES,
      budgetMs: TRIP_OPPORTUNITY_WATCH_HOOK_BUDGET_MS,
    }));
  });

  it("reports its own failure without changing the hook registry", async () => {
    mocks.sweep.mockResolvedValueOnce({
      due: 1,
      claimed: 1,
      alertsCreated: 0,
      expired: 0,
      failed: 1,
      unsettled: 0,
      orgErrors: 0,
    });
    const hook = inboxTickHooks().find(
      ({ name }) => name === TRIP_OPPORTUNITY_WATCH_HOOK_NAME
    );
    await expect(hook?.run({ orgId: "org-a", now, remainingMs: 90_000 }))
      .rejects.toThrow(/did not settle cleanly/);
  });
});
