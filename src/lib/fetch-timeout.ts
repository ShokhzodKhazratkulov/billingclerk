/**
 * fetch with a hard deadline — the ONE wrapper for every external HTTP call
 * (QBO, Telegram, Resend). A hung upstream must fail loudly at a known
 * deadline, not hold a serverless invocation open until the platform kills it
 * (billed time, cron slot blocked, caller sees nothing).
 *
 * OpenRouter model calls use this wrapper plus a caller-owned abort controller,
 * keeping both response headers and body consumption inside one deadline.
 */

export class TimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TimeoutError";
  }
}

export interface FetchWithTimeoutInit extends RequestInit {
  /** Hard deadline for the WHOLE request (connect + headers + body start). */
  timeoutMs: number;
}

export async function fetchWithTimeout(
  input: string | URL,
  { timeoutMs, signal, ...init }: FetchWithTimeoutInit
): Promise<Response> {
  const ctrl = new AbortController();
  // Compose with a caller-supplied signal: whichever aborts first wins.
  const composed = signal ? AbortSignal.any([signal, ctrl.signal]) : ctrl.signal;
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: composed });
  } catch (e) {
    // Only OUR deadline becomes a TimeoutError; a caller abort stays an
    // AbortError so upstream cancellation logic can tell them apart.
    if (ctrl.signal.aborted && !signal?.aborted) {
      const host = (() => {
        try {
          return new URL(input).host;
        } catch {
          return String(input);
        }
      })();
      throw new TimeoutError(`Request to ${host} timed out after ${timeoutMs}ms`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
