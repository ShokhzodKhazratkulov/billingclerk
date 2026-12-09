/** Exact operator-audit contracts for Trip opportunity-watch configuration. */
export const TRIP_OPPORTUNITY_WATCH_AUDIT_COVERAGE = [
  {
    route: "PUT /api/trips/[id]/opportunity-watch",
    routeFile: "src/app/api/trips/[id]/opportunity-watch/route.ts",
    method: "PUT",
    routeBridge: "putTripOpportunityWatchTx",
    auditOwnerFile: "src/lib/trips/opportunity-watch-server.ts",
    action: "trip.opportunity_watch.upsert",
    writer: "logAction",
  },
  {
    route: "DELETE /api/trips/[id]/opportunity-watch",
    routeFile: "src/app/api/trips/[id]/opportunity-watch/route.ts",
    method: "DELETE",
    routeBridge: "disableTripOpportunityWatchTx",
    auditOwnerFile: "src/lib/trips/opportunity-watch-server.ts",
    action: "trip.opportunity_watch.disable",
    writer: "logAction",
  },
] as const;
