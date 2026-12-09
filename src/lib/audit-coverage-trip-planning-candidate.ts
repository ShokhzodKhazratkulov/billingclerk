/** Exact operator-audit contracts for durable Trip-planning writes. */
export const TRIP_PLANNING_CANDIDATE_AUDIT_COVERAGE = [
  {
    route: "POST /api/trips/planning-candidates",
    routeFile: "src/app/api/trips/planning-candidates/route.ts",
    method: "POST",
    routeBridge: "createTripPlanningCandidate",
    auditOwnerFile: "src/lib/trips/planning-candidate-server.ts",
    action: "trip.planning_candidate.create",
    writer: "logActionCritical",
  },
  {
    route: "PATCH /api/trips/planning-candidates/[id]",
    routeFile: "src/app/api/trips/planning-candidates/[id]/route.ts",
    method: "PATCH",
    routeBridge: "mutateTripPlanningCandidate",
    auditOwnerFile: "src/lib/trips/planning-candidate-server.ts",
    action: "trip.planning_candidate.mutate",
    writer: "logActionCritical",
  },
  {
    route: "PUT /api/trips/[id]/plan",
    routeFile: "src/app/api/trips/[id]/plan/route.ts",
    method: "PUT",
    routeBridge: "updateTripPlan",
    auditOwnerFile: "src/lib/trips/plan-update.ts",
    action: "trip.plan.update",
    writer: "logActionCritical",
  },
] as const;
