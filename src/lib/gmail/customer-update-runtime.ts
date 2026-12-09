import "server-only";

export const GMAIL_CUSTOMER_UPDATE_DELIVERY_LEASE_MS = 10 * 60_000;
export const GMAIL_CUSTOMER_UPDATE_MAX_SEND_ATTEMPTS = 3;
export const GMAIL_CUSTOMER_UPDATE_RETRY_BACKOFF_MS = [
  5 * 60_000,
  30 * 60_000,
  2 * 60 * 60_000,
] as const;
