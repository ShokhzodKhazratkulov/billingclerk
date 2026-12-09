/**
 * SAF-6 accidents (Wave B tree 3): every authenticated accident mutation
 * delegates to a helper that writes its audit receipt inside the same withOrg
 * transaction as the operational change. Keeping these classifications in a
 * focused file preserves the manifest's LOC ceiling while the exhaustive
 * census still rejects any unclassified mutation route.
 */
export const ACCIDENTS_NON_DIRECT_AUDIT_CLASSIFICATIONS = [
  {
    routeFile: "src/app/api/safety/accidents/route.ts",
    kind: "audited-helper",
    bridge: "createAccident",
    auditOwnerFile: "src/lib/accidents/write.ts",
  },
  {
    routeFile: "src/app/api/safety/accidents/[id]/route.ts",
    kind: "audited-helper",
    // updateAccident and setAccidentArchived share the same single writer and
    // both emit their receipt before their withOrg transaction can commit.
    bridge: "updateAccident",
    auditOwnerFile: "src/lib/accidents/write.ts",
  },
  {
    routeFile: "src/app/api/safety/accidents/[id]/police-report/route.ts",
    kind: "audited-helper",
    bridge: "attachPoliceReport",
    auditOwnerFile: "src/lib/accidents/write.ts",
  },
  {
    routeFile: "src/app/api/safety/accidents/[id]/seed-claim/route.ts",
    kind: "audited-helper",
    bridge: "seedCargoClaims",
    auditOwnerFile: "src/lib/accidents/seed-cargo-claim.ts",
  },
] as const;
