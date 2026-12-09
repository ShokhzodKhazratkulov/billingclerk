import "server-only";

import { registerInboxTickHook } from "@/lib/inbox/tick-hooks";
import { runTripOpportunityWatchSweep } from "./opportunity-watch-sweep";

export const TRIP_OPPORTUNITY_WATCH_HOOK_NAME = "trip-opportunity-watch";
export const TRIP_OPPORTUNITY_WATCH_HOOK_BUDGET_MS = 90_000;
export const TRIP_OPPORTUNITY_WATCH_HOOK_MAX_WATCHES = 10;

registerInboxTickHook({
  name: TRIP_OPPORTUNITY_WATCH_HOOK_NAME,
  run: async ({ orgId, now, remainingMs }) => {
    const available = remainingMs ?? TRIP_OPPORTUNITY_WATCH_HOOK_BUDGET_MS;
    // Preserve Inbox latency: never start fan-out without room for two bounded
    // 35s provider waves plus transaction/serialization headroom. Every runner
    // still consumes the durable org + system-actor tripRoute budgets.
    if (available < TRIP_OPPORTUNITY_WATCH_HOOK_BUDGET_MS) return;
    const result = await runTripOpportunityWatchSweep(now, {
      onlyOrgId: orgId,
      maxOrgs: 1,
      maxWatches: TRIP_OPPORTUNITY_WATCH_HOOK_MAX_WATCHES,
      budgetMs: TRIP_OPPORTUNITY_WATCH_HOOK_BUDGET_MS,
      leaseOwner: `inbox-tick:trip-opportunities:${orgId}:${now.toISOString()}`,
    });
    console.info("[trip-opportunity-watch] org result", JSON.stringify({
      orgId,
      due: result.due,
      claimed: result.claimed,
      alertsCreated: result.alertsCreated,
      expired: result.expired,
      failed: result.failed,
      unsettled: result.unsettled,
    }));
    if (result.orgErrors > 0 || result.failed > 0 || result.unsettled > 0) {
      throw new Error("Trip opportunity watch sweep did not settle cleanly.");
    }
  },
});
