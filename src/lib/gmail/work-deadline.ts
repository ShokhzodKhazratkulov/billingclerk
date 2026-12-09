/** Pure wall-clock admission rules shared by Gmail API push and recovery workers. */

/** Vercel stops the routes at 300s. Leave 30s for failure settlement, telemetry,
 * response serialization, and platform scheduling variance. */
export const GMAIL_ROUTE_WORK_BUDGET_MS = 270_000;

/** A read can include a forced OAuth refresh plus bounded provider retries.
 * gmailFetch also enforces the absolute route deadline, so this reservation is
 * admission headroom rather than the only safety boundary. */
export const GMAIL_API_READ_RESERVATION_MS = 110_000;

/** Minimum window required before claiming one classification. Gmail transport
 * calls remain clamped to the route-wide absolute deadline, so later provider
 * work fails retryably instead of crossing the platform limit. Keeping this at
 * one full Gmail request also lets history catch-up hand off useful work after
 * its initial history read; a reservation equal to the entire 240s maintenance
 * envelope made every catch-up defer after even 1ms of discovery work. */
export const GMAIL_CLASSIFICATION_RESERVATION_MS =
  GMAIL_API_READ_RESERVATION_MS;

/** Raw-message reads may retry for ~64s; archiving can use 20s. The remainder
 * covers tenant writes and durable claim settlement. AI has a separate budget. */
export const GMAIL_RECON_NON_AI_RESERVATION_MS = 150_000;

export function gmailWorkRemainingMs(
  deadlineAtMs: number,
  nowMs = Date.now()
): number {
  if (!Number.isFinite(deadlineAtMs)) return 0;
  return Math.max(0, deadlineAtMs - nowMs);
}

export function canStartGmailWork(
  deadlineAtMs: number,
  reservationMs: number,
  nowMs = Date.now()
): boolean {
  return (
    Number.isFinite(reservationMs) &&
    reservationMs > 0 &&
    gmailWorkRemainingMs(deadlineAtMs, nowMs) >= reservationMs
  );
}
