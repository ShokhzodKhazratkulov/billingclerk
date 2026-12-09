/**
 * A HANG is worse than an error, and this is the only shape available for the
 * requests that cannot carry an `AbortSignal`.
 *
 * ZERO network imports and zero durable-store imports, so every decision here is
 * asserted in node.
 *
 * THE DEFECT THIS EXISTS FOR (F2). iOS does not fail a socket on a dead network;
 * it waits, for minutes, on a captive portal or a half-open LTE connection.
 * `apiRequest` has a 12s deadline because of that. The five raw `fetch` calls in
 * `inspection/transport.ts` had none, and neither did any sync pass as a whole —
 * so one wedged upload froze the ENTIRE queue system: `offline-sync-provider`'s
 * `running.current` and `driver-outbox-sync`'s `activeRun` coalesce every later
 * trigger into the dead promise, `setSyncFailures` and the retry timer only run
 * at the END of a pass, and `sync-isolation`'s boundary catches throws, not
 * hangs. Nothing said anything, ever again, until a force-quit.
 *
 * WHY A RACE AND NOT AN ABORT. The release gate
 * (`verify-ios-network-source-contract.mjs`) pins each reviewed transport call's
 * options object to EXACTLY `method`, `credentials`, `redirect`, `headers`,
 * `body` — `strictProperties` fails on any sixth key, so a `signal` there is a
 * contract violation, correctly: those five statements are the app's audited
 * upload boundary. `apiRequest` can abort because its reviewed options already
 * spread `...init`, and the signal rides in through that. These cannot, so the
 * bound is on the PROMISE rather than the socket: the request keeps running in
 * the background until iOS gives up, but the queue is released, the failure is
 * classified and the driver is told. That is the difference between one lost
 * upload and a phone that never syncs again.
 */

/**
 * A photo body, not a JSON body.
 *
 * `apiRequest`'s 12s is sized for a round trip that carries kilobytes. An
 * inspection photo is a downscaled JPEG in the low hundreds of kilobytes, and a
 * driver at a gate on one bar can legitimately need most of a minute to push
 * one. Cutting that off at 12s would turn a slow-but-working upload into a
 * failed one, re-queue it, and re-send the same bytes — strictly worse than
 * waiting. 60s sits above the slowest upload we are willing to call healthy and
 * far below the multi-minute wait iOS will otherwise sit through.
 */
export const UPLOAD_DEADLINE_MS = 60_000;

/**
 * One sync queue's share of a pass.
 *
 * Above the slowest single request either deadline above permits, so a queue is
 * only ever cut off by work that is genuinely stuck rather than by work that is
 * merely slow, and low enough that a wedged queue costs one pass rather than the
 * life of the install.
 */
export const SYNC_QUEUE_DEADLINE_MS = 120_000;

/**
 * Matches Expo's offline error shape so ONE predicate covers timeout and
 * transport failure alike (`offline/transport-failures.ts`). A bare "Aborted"
 * or "timed out" that `isTransportFailure` does not recognize is classified as
 * a hard failure, and a hard failure does not retry.
 */
export function requestTimeoutError(path: string): Error {
  const error = new Error(`fetch failed: request to ${path} timed out`);
  error.name = 'FetchError';
  return error;
}

/**
 * Run `work` under a hard deadline.
 *
 * The losing promise is not cancelled — it cannot be, see the header — so its
 * eventual rejection is absorbed here. Without that, a request that times out
 * and THEN fails produces an unhandled rejection: a red box in dev, silence in
 * prod, and neither is the failure the driver needs to see.
 */
export async function withDeadline<T>(
  deadlineMs: number,
  onTimeout: () => Error,
  work: () => Promise<T>
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const running = work();
  running.catch(() => undefined);
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(onTimeout()), deadlineMs);
  });
  try {
    return await Promise.race([running, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** `withDeadline` for a network request: the timeout wears the transport shape. */
export function withRequestDeadline<T>(
  path: string,
  deadlineMs: number,
  work: () => Promise<T>
): Promise<T> {
  return withDeadline(deadlineMs, () => requestTimeoutError(path), work);
}
