/** ZERO-server-import query keys for ACC-10 credit exposure coherence. */
export const customerCreditKeyRoot = ["customer-credit"] as const;
export const customerCreditKey = (customerId: string) =>
  [...customerCreditKeyRoot, customerId] as const;
export const creditLimitSettingsKey = ["settings", "credit-limit"] as const;
