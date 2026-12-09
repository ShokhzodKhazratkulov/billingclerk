/**
 * fetch → JSON with res.ok enforced — the single place an HTTP failure becomes
 * a thrown Error, shared by every TanStack Query hook (use-loads, use-drivers).
 *
 * `fetch` only REJECTS on a network error. An HTTP 4xx/5xx (RLS deny, Zod
 * validation 400, duplicate 409, 404) is a RESOLVED response, so a caller that
 * forgets `res.ok` silently swallows the failure. Centralizing the check here
 * turns every non-2xx into a rejected promise carrying the server's { error }
 * message, so `useQuery`'s error state / `useMutation.onError` ALWAYS fire.
 */
export class RequestJsonError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null = null,
    /** The full parsed error-response body (e.g. `{error, requires}` on a
     *  compliance 422) — added so a caller can read structured refusal detail
     *  (docs/DEFECT_LOG.md C-27, D-2026-0829-1: `.message` alone is only
     *  `body.error`, so re-parsing it as JSON always throws and silently
     *  discards every other field). `.message`/`.code` are unchanged so no
     *  existing caller's behavior shifts. */
    readonly detail: Record<string, unknown> | undefined = undefined
  ) {
    super(message);
    this.name = "RequestJsonError";
  }
}

export function isRequestAbortError(error: unknown): boolean {
  return typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "AbortError";
}

export async function requestJson<T>(input: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(input, init);
  } catch (error) {
    if (isRequestAbortError(error)) throw error;
    // Network-level failure (offline, DNS, CORS). Give a stable message the
    // caller can alert verbatim.
    throw new Error("Network error. Check your connection and try again.");
  }

  if (res.status === 401 && typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
    // Expired session: send the user to sign-in with a next= back-link. The full
    // navigation tears down the whole process, which destroys the in-memory
    // TanStack cache — that IS the "clear query cache on session expiry"
    // requirement. Importing queryClient here to clear it would create a
    // hooks→provider circular dependency, so process death is the cache clear.
    // We still throw so pending useQuery/useMutation callers settle (reject)
    // instead of hanging on a promise that never resolves during the redirect.
    const next = window.location.pathname + window.location.search;
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- A full navigation clears authenticated caches after session expiry.
    window.location.assign("/login?next=" + encodeURIComponent(next));
    throw new Error("Session expired — redirecting to sign-in.");
  }

  if (!res.ok) {
    // The API returns { error: string } on failure. Fall back to the status if
    // the body isn't JSON (e.g. a proxy 502 with an HTML body).
    const body = await res.json().catch((error: unknown) => {
      // fetch resolves at headers; cancellation can still interrupt the body.
      if (isRequestAbortError(error)) throw error;
      return {} as Record<string, unknown>;
    });
    throw new RequestJsonError(
      (typeof body?.error === "string" && body.error) || `Request failed (${res.status})`,
      res.status,
      typeof body?.code === "string" ? body.code : null,
      body && typeof body === "object" ? body : undefined
    );
  }

  // These hooks promise JSON. A malformed/empty 2xx body is not success: letting
  // it resolve as `{}` would fire optimistic mutation success/toasts and convert
  // query outages into plausible empty or permissionless UI.
  try {
    return (await res.json()) as T;
  } catch (error) {
    if (isRequestAbortError(error)) throw error;
    throw new RequestJsonError(
      `Invalid JSON response from ${typeof input === "string" ? input : "request"}`,
      res.status,
      "INVALID_JSON_RESPONSE"
    );
  }
}
