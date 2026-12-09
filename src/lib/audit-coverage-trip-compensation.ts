/** Audit-manifest slice for Trip compensation's money-bearing mutations. */
export const TRIP_COMPENSATION_AUDIT_COVERAGE = [
  {
    route: "POST /api/trips/compensation-policies",
    routeFile: "src/app/api/trips/compensation-policies/route.ts",
    method: "POST",
    routeBridge: "reviseTripCompensationPolicyTx",
    auditOwnerFile: "src/lib/trips/compensation-policy-server.ts",
    action: "trip.compensation_policy.revise",
    writer: "logActionCritical",
  },
  {
    route: "DELETE /api/trips/compensation-policies",
    routeFile: "src/app/api/trips/compensation-policies/route.ts",
    method: "DELETE",
    routeBridge: "endTripCompensationPolicyTx",
    auditOwnerFile: "src/lib/trips/compensation-policy-server.ts",
    action: "trip.compensation_policy.end",
    writer: "logActionCritical",
  },
  {
    route: "POST /api/trips/[id]/compensation",
    routeFile: "src/app/api/trips/[id]/compensation/route.ts",
    method: "POST",
    routeBridge: "confirmTripCompensationTx",
    auditOwnerFile: "src/lib/trips/compensation-server.ts",
    action: "trip.compensation.confirm",
    writer: "logActionCritical",
  },
  {
    route: "DELETE /api/trips/[id]/compensation",
    routeFile: "src/app/api/trips/[id]/compensation/route.ts",
    method: "DELETE",
    routeBridge: "voidTripCompensationTx",
    auditOwnerFile: "src/lib/trips/compensation-server.ts",
    action: "trip.compensation.void",
    writer: "logActionCritical",
  },
] as const;
