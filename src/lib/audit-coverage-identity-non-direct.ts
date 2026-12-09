export const IDENTITY_NON_DIRECT_AUDIT_CLASSIFICATIONS = [
  {
    routeFile: "src/app/api/organizations/route.ts",
    kind: "session-or-provider",
    reason: "POST selects the active organization in an HTTP-only session cookie and does not mutate tenant operations data.",
  },
  {
    routeFile: "src/app/api/invitations/accept/route.ts",
    kind: "session-or-provider",
    reason: "POST consumes a token-bound identity invitation and selects its organization; it does not mutate tenant operations data.",
  },
] as const;
