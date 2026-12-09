/**
 * Request-scoped Gmail wall-clock deadline.
 *
 * Gmail helpers are intentionally layered (history -> classification -> labels ->
 * transport). Threading a timeout through every public helper is both brittle and
 * easy to omit. AsyncLocalStorage keeps one absolute deadline attached to the
 * current Node.js request while gmailFetch remains the single enforcement point.
 */
import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { GmailConnectionError } from "@/lib/gmail/client-error";

const gmailRequestDeadline = new AsyncLocalStorage<number>();

export function withGmailRequestDeadline<T>(
  deadlineAtMs: number,
  work: () => Promise<T>
): Promise<T> {
  if (!Number.isFinite(deadlineAtMs)) {
    throw new Error("Gmail request deadline must be finite");
  }
  return gmailRequestDeadline.run(deadlineAtMs, work);
}

export function currentGmailRequestDeadline(): number | undefined {
  return gmailRequestDeadline.getStore();
}

function deadlineError(): GmailConnectionError {
  return new GmailConnectionError(
    "Gmail request stopped at the route deadline",
    "google_error",
    { requestStage: "dispatch" }
  );
}

function remainingMs(): number | null {
  const deadlineAtMs = currentGmailRequestDeadline();
  return deadlineAtMs === undefined
    ? null
    : Math.max(0, deadlineAtMs - Date.now());
}

export function gmailRequestTimeoutMs(maximumMs: number): number {
  const availableMs = remainingMs();
  if (availableMs === null) return maximumMs;
  if (availableMs <= 0) throw deadlineError();
  return Math.max(1, Math.min(maximumMs, availableMs));
}

export async function beforeGmailRequestDeadline<T>(
  work: () => Promise<T>
): Promise<T> {
  const availableMs = remainingMs();
  if (availableMs === null) return work();
  if (availableMs <= 0) throw deadlineError();

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(deadlineError()), availableMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function assertGmailRetryDelayFits(delayMs: number): void {
  const availableMs = remainingMs();
  if (availableMs !== null && availableMs <= delayMs) throw deadlineError();
}
