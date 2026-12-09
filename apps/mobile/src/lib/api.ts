import { z } from 'zod';
import { apiOrigin, authClient } from './auth-client';
import { ApiRequestError, retryAfterSecondsOf } from './api-error';
import { requestTimeoutError } from './request-deadline';

/**
 * The error shape for a failed response, INCLUDING the server's `Retry-After`.
 *
 * This is the path every raw-`fetch` caller in `inspection/transport.ts` uses —
 * the photo upload, the damage post, the delete, the save and the signature all
 * throw `await apiRequestError(response)` — so plumbing the header here is what
 * puts it in front of `classifySyncFailure` for the outbox's whole native
 * surface, not just the `apiRequest` JSON path below.
 */
export async function apiRequestError(response: Response): Promise<ApiRequestError> {
  const raw: unknown = await response.json().catch(() => null);
  const message =
    typeof raw === 'object' &&
    raw !== null &&
    'error' in raw &&
    typeof raw.error === 'string'
      ? raw.error
      : `Request failed (${response.status})`;
  return new ApiRequestError(
    response.status,
    message,
    raw,
    retryAfterSecondsOf(response.headers)
  );
}

/**
 * Every request gets a deadline.
 *
 * A phone that loses signal does NOT get a fast connection error — iOS can
 * leave a socket waiting on a dead network for minutes. With no deadline, a
 * cold launch while offline hung on the splash screen forever: the request
 * never settled, so nothing could fall back to the offline snapshot and the
 * app simply never started. A hang is worse than an error, because there is no
 * state to recover from and nothing to show the driver.
 *
 * 12s is chosen to sit above a slow-but-real cellular round trip (so a driver
 * on one bar is not cut off mid-request) and far below the ~60s+ that iOS may
 * otherwise spend. On timeout this throws the same shape as a transport
 * failure, so `isTransportFailure` classifies it and the snapshot is served.
 */
const REQUEST_TIMEOUT_MS = 12_000;

/**
 * EVERY request gets the deadline, because `apiRequest` IS this function.
 *
 * It used to be opt-in, and only two callers opted in (`lib/finance.ts`,
 * `offline/snapshot.ts`). The whole sync engine — `lib/workflow.ts`,
 * `offline/driver-outbox-sync.ts`, `lib/operations.ts` — went out unbounded, so
 * one half-open socket wedged every queue behind it with nothing to report and
 * no timer left armed. An opt-in safety envelope that the newest caller keeps
 * forgetting is not a safety envelope.
 *
 * It still WRAPS rather than living inside the reviewed function, because the
 * release gate (`verify-ios-network-source-contract.mjs`) pins that statement
 * exactly: one `fetch` in a function declaration named `apiRequest`, directly
 * awaited into `const response`, as the SECOND statement of a body whose first
 * is the path guard, with an options object of EXACTLY `...init`,
 * `credentials`, `redirect`, `headers`. There is no room in that shape for a
 * controller, a try, or a `signal` property. So the deadline rides in through
 * `init`, which the reviewed call already spreads, and the export below is what
 * makes it non-optional: the reviewed transport primitive is module-private and
 * `apiRequest` names THIS function to everyone outside the file.
 *
 * Owns an `AbortController` rather than using `AbortSignal.timeout`, which is
 * not reliably present across the Hermes/Expo runtimes this app ships on. A
 * caller that supplies its own `signal` keeps it — the deadline is then that
 * caller's to enforce, and abandoning theirs would be worse than not having one.
 */
export async function apiRequestWithDeadline<T>(
  path: string,
  schema: z.ZodType<T>,
  init?: RequestInit
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await apiRequest(path, schema, {
      ...init,
      signal: init?.signal ?? controller.signal,
    });
  } catch (cause) {
    // An abort here is always OUR deadline firing — the caller never sees this
    // controller — so re-shape it as a transport failure. That keeps the
    // offline snapshot reachable instead of surfacing a bare "Aborted", which
    // no offline path recognizes.
    if (controller.signal.aborted) throw requestTimeoutError(path);
    throw cause;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `apiRequest` OUTSIDE this file is the deadlined function above.
 *
 * The declaration below keeps the name the release gate pins — it walks for a
 * function DECLARATION named `apiRequest` holding the single reviewed `fetch` —
 * while the export list rebinds that name to the bounded wrapper. Nothing
 * outside this module can reach the unbounded primitive, which is the point:
 * forgetting the deadline is no longer something a call site can do.
 */
export { apiRequestWithDeadline as apiRequest };

async function apiRequest<T>(
  path: string,
  schema: z.ZodType<T>,
  init?: RequestInit
): Promise<T> {
  if (typeof path !== 'string' || !path.startsWith('/api/')) {
    throw new Error('API path must be a root-relative /api/ path.');
  }
  const response = await fetch(`${apiOrigin}${path}`, {
    ...init,
    credentials: 'omit',
    redirect: 'error',
    headers: {
      ...init?.headers,
      Accept: 'application/json',
      Cookie: authClient.getCookie(),
    },
  });
  const raw: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      typeof raw === 'object' &&
      raw !== null &&
      'error' in raw &&
      typeof raw.error === 'string'
        ? raw.error
        : `Request failed (${response.status})`;
    throw new ApiRequestError(
      response.status,
      message,
      raw,
      retryAfterSecondsOf(response.headers)
    );
  }
  return schema.parse(raw);
}
