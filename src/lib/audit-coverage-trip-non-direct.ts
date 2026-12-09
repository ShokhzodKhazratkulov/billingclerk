/** Trip endpoints that accept POST bodies but do not commit an operator command. */
export const TRIP_NON_DIRECT_AUDIT_CLASSIFICATIONS = [
  { routeFile: "src/app/api/trips/opportunity-alerts/[id]/view/route.ts", kind: "audited-helper", bridge: "viewTripOpportunityAlertTx", auditOwnerFile: "src/lib/trips/opportunity-watch-server.ts" },
  { routeFile: "src/app/api/trips/opportunity-alerts/[id]/dismiss/route.ts", kind: "audited-helper", bridge: "dismissTripOpportunityAlertTx", auditOwnerFile: "src/lib/trips/opportunity-watch-server.ts" },
  { routeFile: "src/app/api/trips/opportunity-alerts/[id]/accept/route.ts", kind: "audited-helper", bridge: "acceptTripOpportunityAlertTx", auditOwnerFile: "src/lib/trips/opportunity-watch-accept-server.ts" },
  { routeFile: "src/app/api/trips/location-search/route.ts", kind: "read-only-preview", reason: "POST proxies bounded authenticated Mapbox search for an ephemeral Trip candidate and writes no tenant state." },
  { routeFile: "src/app/api/trips/scenarios/preview/route.ts", kind: "read-only-preview", reason: "POST returns a tenant-scoped what-if projection without creating a Trip, Load, command, audit, or financial row." },
  { routeFile: "src/app/api/trips/scenarios/route/route.ts", kind: "read-only-command", reason: "POST returns rate-limited Mapbox route economics for an ephemeral scenario without committing tenant state." },
  { routeFile: "src/app/api/trips/experience-events/route.ts", kind: "product-telemetry", reason: "POST appends privacy-minimized, idempotent usability measurements; it changes no operational, financial, audit, or command entity." },
  {
    routeFile: "src/app/api/trips/[id]/compensation/preview/route.ts",
    kind: "read-only-preview",
    reason: "POST carries optional manual-pay input for a deterministic calculation, but the handler only reads Trip facts and creates no operational, financial, audit, or command row.",
  },
  {
    routeFile: "src/app/api/trips/pilot/route.ts",
    kind: "product-telemetry",
    reason: "POST records an idempotent authenticated surface-view measurement for the 28-day Trip adoption gate; it changes no operational or financial entity.",
  },
] as const;
