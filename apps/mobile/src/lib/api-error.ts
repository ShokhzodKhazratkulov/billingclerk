/**
 * Read the server's machine-readable refusal discriminant off a parsed body.
 *
 * Two vocabularies exist in this API and both are load-bearing: `/api/mobile/v1`
 * routes emit `reason` (the workflow route's own result discriminant, and
 * finance/mark-paid), while `/api/inspect/damage` emits `code`
 * (`damage_not_found`, `link_race`). One reader covers both — forking a third
 * name here is how a client ends up unable to tell a refusal that clears from
 * one that never will.
 */
function refusalReason(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const record = body as Record<string, unknown>;
  if (typeof record.reason === 'string') return record.reason;
  if (typeof record.code === 'string') return record.code;
  return null;
}

/**
 * The `Retry-After` header as a whole number of seconds, or null.
 *
 * RFC 9110 permits TWO forms — `delay-seconds` and an HTTP-date — and only the
 * first is parsed here. `rateLimitedResponse` (src/lib/rate-limit.ts) sends
 * `String(retryAfterSeconds)` and nothing in this API sends the date form, so
 * parsing it would be code with no producer and no test that can observe it
 * being wrong. Anything this cannot read as a bare non-negative integer returns
 * null, which restores exactly today's behaviour — the local backoff curve.
 *
 * FAILS TO NULL, never to zero. Zero would read downstream as "the server asked
 * for no wait at all", which is the opposite of what an unparseable header
 * means, and it would let a client hammer a limiter it could not understand.
 */
export function parseRetryAfterSeconds(
  header: string | null | undefined
): number | null {
  if (typeof header !== 'string') return null;
  const trimmed = header.trim();
  // Digits only. The HTTP-date form always carries letters, commas and colons,
  // so this rejects it wholesale rather than half-reading it, and it also
  // rejects `1.5`, `-1`, `1s` and the empty string.
  if (!/^\d+$/.test(trimmed)) return null;
  const seconds = Number(trimmed);
  return Number.isSafeInteger(seconds) ? seconds : null;
}

/**
 * Read `Retry-After` off a response's headers.
 *
 * Takes `Headers | undefined` rather than the `Response` itself, and the
 * `undefined` is deliberate rather than defensive noise: several suites hand
 * `fetch` a plain object literal (`{ ok, status, json }`) as a stand-in
 * Response, with no `headers` at all. A bare `response.headers.get(...)` would
 * throw a TypeError out of the ERROR path of `apiRequest` — turning "Forbidden"
 * into a crash — in every one of them (defect class C-33: a shared helper grows
 * a read, and every hand-rolled double degrades in silence). The signature
 * states the fact instead of hiding it behind an optional chain.
 */
export function retryAfterSecondsOf(headers: Headers | undefined): number | null {
  return parseRetryAfterSeconds(headers?.get('Retry-After'));
}

export class ApiRequestError extends Error {
  readonly status: number;
  /** The parsed refusal body, or null when the response carried no JSON. */
  readonly body: unknown;
  /**
   * The server's refusal discriminant, or null when it named none.
   *
   * Null is the safe value: `classifySyncFailure` only softens a refusal it can
   * NAME, so an unnamed 409/422 keeps today's terminal behaviour.
   */
  readonly reason: string | null;
  /**
   * Seconds the SERVER asked the client to wait, or null when it asked for
   * nothing this build can read.
   *
   * LAST and OPTIONAL on purpose. Every other construction site in this app
   * synthesizes a local failure from no response at all — `sync.ts` throws four
   * local 422s for a photo file that is gone from the device, `pti-sync.ts` one
   * more, `qa.ts` two simulated failures, `demo-workflow.ts` four demo
   * refusals — and none of them has a header to pass. Defaulting to null keeps
   * every one of them compiling and behaving exactly as it does today.
   */
  readonly retryAfterSeconds: number | null;

  constructor(
    status: number,
    message: string,
    body: unknown = null,
    retryAfterSeconds: number | null = null
  ) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.body = body;
    this.reason = refusalReason(body);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
