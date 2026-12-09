/** PTI mutation routes delegate their receipts to transaction-scoped helpers. */
export const PTI_NON_DIRECT_AUDIT_CLASSIFICATIONS = [
  {
    routeFile: "src/app/api/mobile/v1/pti/reports/[id]/route.ts",
    kind: "audited-helper",
    bridge: "archivePtiReport",
    auditOwnerFile: "src/lib/pti-report-read.ts",
  },
  {
    routeFile: "src/app/api/settings/pti/exceptions/route.ts",
    kind: "audited-helper",
    bridge: "authorizePtiException",
    auditOwnerFile: "src/lib/pti-office-exceptions.ts",
  },
  {
    routeFile: "src/app/api/mobile/v1/pti/route.ts",
    kind: "audited-helper",
    bridge: "submitPti",
    auditOwnerFile: "src/lib/pti.ts",
  },
  {
    routeFile: "src/app/api/mobile/v1/pti/reopen/route.ts",
    kind: "audited-helper",
    bridge: "reopenPtiSubmission",
    auditOwnerFile: "src/lib/pti-submission-fence.ts",
  },
  {
    routeFile: "src/app/api/mobile/v1/pti/defects/route.ts",
    kind: "audited-helper",
    bridge: "markPtiDefectRepaired",
    auditOwnerFile: "src/lib/pti-defects.ts",
  },
] as const;
