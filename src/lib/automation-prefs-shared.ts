/** Client-safe automation vocabulary. Never import the server preference lib in UI code. */
export const AUTOMATION_KEYS = [
  "reconAgent",
  "verifyAgent",
] as const;

export type AutomationKey = (typeof AUTOMATION_KEYS)[number];
export type AutomationPrefs = Record<AutomationKey, boolean>;
