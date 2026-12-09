/**
 * Choose the next FUTURE durable retry deadline.
 *
 * A sync pass has already attempted every command that is eligible now. A
 * stored deadline at or before that pass's clock is therefore not another
 * wake-up instruction: it belongs to a command the pass could not advance
 * (for example, one held behind an earlier intent). Re-arming from that stale
 * deadline closes a hot loop because the provider clamps negative delays to
 * 100ms and then reads the same deadline after every pass.
 *
 * Invalid timestamps fail loud. Silently treating corrupt durable state as
 * "no retry" would strand work without the queue banner that tells the driver
 * to keep the app installed and contact support.
 */
export function nextFutureRetryAt(
  retryTimes: readonly string[],
  now: Date
): string | null {
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) {
    throw new Error('The retry scheduler received an invalid clock.');
  }

  let earliest: { at: string; ms: number } | null = null;
  for (const at of retryTimes) {
    const ms = Date.parse(at);
    if (!Number.isFinite(ms)) {
      throw new Error('Saved offline retry timing is unreadable.');
    }
    if (ms <= nowMs) continue;
    if (!earliest || ms < earliest.ms) earliest = { at, ms };
  }
  return earliest?.at ?? null;
}
