/** Every workflow policy/evidence mutation delegates to an audited tenant transaction. */
export const DRIVER_WORKFLOW_AUDIT_CLASSIFICATIONS = [
  { routeFile: "src/app/api/collections/route.ts", kind: "audited-helper", bridge: "reviewCollectionTx", auditOwnerFile: "src/lib/collection-review.ts" },
  { routeFile: "src/app/api/external-inspections/policies/route.ts", kind: "audited-helper", bridge: "configureInspectionPolicy", auditOwnerFile: "src/lib/external-inspection/policy-server.ts" },
  { routeFile: "src/app/api/external-inspections/evidence/route.ts", kind: "audited-helper", bridge: "reviewExternalDocument", auditOwnerFile: "src/lib/external-inspection/evidence-server.ts" },
  { routeFile: "src/app/api/mobile/v1/external-inspections/attestations/route.ts", kind: "audited-helper", bridge: "recordExternalInspectionAttestation", auditOwnerFile: "src/lib/external-inspection/attestation-server.ts" },
] as const;
