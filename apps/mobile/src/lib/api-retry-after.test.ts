import { describe, expect, it } from 'vitest';
import {
  ApiRequestError,
  parseRetryAfterSeconds,
  retryAfterSecondsOf,
} from './api-error';
import {
  RETRY_AFTER_CEILING_MS,
  classifySyncFailure,
  honoredRetryDelayMs,
  retryDelayMs,
} from '@/inspection/sync-contract';

/**
 * THE DEFECT: the server has always sent `Retry-After: <seconds>` with every
 * 429 (`rateLimitedResponse`, src/lib/rate-limit.ts) and the client threw it
 * away — `classifySyncFailure` computed `retryDelayMs(attempts)`, which at
 * attempt 1 is ONE SECOND against a per-minute bucket. The outbox argued with
 * a limiter that had already told it the answer.
 */
describe('Retry-After parsing', () => {
  it('reads the RFC 9110 delay-seconds form', () => {
    expect(parseRetryAfterSeconds('30')).toBe(30);
    expect(parseRetryAfterSeconds(' 30 ')).toBe(30);
    expect(parseRetryAfterSeconds('0')).toBe(0);
  });

  it('IGNORES the HTTP-date form rather than half-reading it', () => {
    // Nothing in this API produces it. A partial parse would be worse than
    // none: `Wed` is not a number of seconds, and `Number('Wed, 21 Oct...')`
    // is NaN, which must never reach an arithmetic backoff.
    expect(parseRetryAfterSeconds('Wed, 21 Oct 2026 07:28:00 GMT')).toBeNull();
  });

  it('fails to NULL on every malformed form, never to zero', () => {
    // Zero would read downstream as "the server asked for no wait at all",
    // which is the opposite of what an unreadable header means.
    for (const header of ['', '   ', '-1', '1.5', '1s', 'soon', '+5', 'NaN']) {
      expect(parseRetryAfterSeconds(header)).toBeNull();
    }
    expect(parseRetryAfterSeconds(null)).toBeNull();
    expect(parseRetryAfterSeconds(undefined)).toBeNull();
  });

  it('survives a response double that carries no headers at all', () => {
    // C-33. Several suites hand `fetch` a plain `{ ok, status, json }` object,
    // and a bare `response.headers.get(...)` would throw a TypeError out of the
    // error path of `apiRequest` in every one of them.
    expect(retryAfterSecondsOf(undefined)).toBeNull();
    expect(retryAfterSecondsOf(new Headers({ 'Retry-After': '45' }))).toBe(45);
    expect(retryAfterSecondsOf(new Headers())).toBeNull();
  });
});

describe('honouring the server ask', () => {
  it('NEVER shortens the local curve', () => {
    // attempts 8 is well up the curve; a 1-second ask must not win.
    expect(honoredRetryDelayMs(8, 1)).toBe(retryDelayMs(8));
    expect(honoredRetryDelayMs(1, 0)).toBe(retryDelayMs(1));
  });

  it('lengthens to the server ask when the ask is longer', () => {
    // THE REGRESSION: attempt 1 against a per-minute bucket used to wait 1s.
    expect(retryDelayMs(1)).toBe(1_000);
    expect(honoredRetryDelayMs(1, 60)).toBe(60_000);
  });

  it('keeps the local curve when no header was read', () => {
    expect(honoredRetryDelayMs(4, null)).toBe(retryDelayMs(4));
  });

  it('caps an extreme ask so the outbox cannot go dark', () => {
    expect(honoredRetryDelayMs(1, 3_600)).toBe(RETRY_AFTER_CEILING_MS);
  });
});

describe('classifySyncFailure honours a 429 Retry-After', () => {
  const now = new Date('2026-08-17T10:00:00.000Z');

  it('THE REGRESSION: a 429 carrying Retry-After waits the server ask', () => {
    const error = new ApiRequestError(429, 'Too many requests', null, 60);
    const decision = classifySyncFailure(error, 1, now);
    expect(decision.status).toBe('retryable');
    expect(decision.nextAttemptAt).toBe('2026-08-17T10:01:00.000Z');
  });

  it('a 429 with no header keeps exactly today s curve', () => {
    const decision = classifySyncFailure(
      new ApiRequestError(429, 'Too many requests'),
      1,
      now
    );
    expect(decision.nextAttemptAt).toBe('2026-08-17T10:00:01.000Z');
  });

  it('a 503 carrying the header is honoured on the same rule', () => {
    const decision = classifySyncFailure(
      new ApiRequestError(503, 'Unavailable', null, 120),
      1,
      now
    );
    expect(decision.nextAttemptAt).toBe('2026-08-17T10:02:00.000Z');
  });

  it('leaves every non-retryable status alone', () => {
    // A header on a 401/403/409 must not manufacture a retry that the
    // classifier has decided is terminal.
    const blocked = classifySyncFailure(
      new ApiRequestError(403, 'Forbidden', null, 600),
      1,
      now
    );
    expect(blocked.status).toBe('blocked');
    expect(blocked.nextAttemptAt).toBeNull();
  });
});
