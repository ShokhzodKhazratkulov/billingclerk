import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from './api-error';
import { expenseSubmitRecovery, moneyWriteFailureMessage } from './finance';

// `finance` pulls `@/lib/api`, whose auth-client drags in Expo native modules
// vitest cannot parse. The unit under test is pure; the transport is unused.
// vitest hoists this above the imports.
vi.mock('@/lib/api', () => ({ apiRequest: vi.fn() }));
// finance.ts reads the demo flag through expo-constants; node cannot parse that module.
vi.mock('@/lib/runtime-modes', () => ({ mobileRuntimeModes: { demoMode: false } }));

describe('expenseSubmitRecovery', () => {
  it('rotates the requestId on a 409 — the id is burned server-side', () => {
    // Without rotation every later submit fails forever, including one where
    // the driver fixed the amount: the server keeps the first row under this
    // id and refuses any different money.
    const recovery = expenseSubmitRecovery(
      new ApiRequestError(
        409,
        'This request ID was already used for a different expense.'
      )
    );
    expect(recovery.rotateRequestId).toBe(true);
    // The driver gets a line they can act on, not the raw idempotency string.
    expect(recovery.message).toContain('check the list');
  });

  it('preserves the requestId on any other failure so a retry replays', () => {
    for (const error of [
      new ApiRequestError(500, 'Failed to submit expense'),
      new ApiRequestError(403, 'You do not have permission to submit expenses.'),
      new Error('Network request failed'),
    ]) {
      const recovery = expenseSubmitRecovery(error);
      expect(recovery.rotateRequestId).toBe(false);
      expect(recovery.message).toBe((error as Error).message);
    }
  });

  it('never surfaces a non-Error throw as gibberish', () => {
    const recovery = expenseSubmitRecovery('boom');
    expect(recovery.rotateRequestId).toBe(false);
    expect(recovery.message).toBe('The request could not be sent.');
  });

  it('translates a timeout into honest may-have-landed copy, id preserved', () => {
    // The 12s deadline throws Expo's FetchError shape. "Not recorded" +
    // a raw "fetch failed: request to /api/… timed out" told the driver a
    // developer string and a possible lie at once — the write may have
    // LANDED. The id is preserved so the retry replays instead of duplicating.
    const timeout = new Error(
      'fetch failed: request to /api/mobile/v1/finance/expenses timed out'
    );
    timeout.name = 'FetchError';
    const recovery = expenseSubmitRecovery(timeout);
    expect(recovery.rotateRequestId).toBe(false);
    expect(recovery.message).toContain('may have been recorded');
    expect(recovery.message).not.toContain('fetch failed');
  });

  it('moneyWriteFailureMessage passes server messages through verbatim', () => {
    expect(
      moneyWriteFailureMessage(new ApiRequestError(409, 'Version conflict'))
    ).toBe('Version conflict');
    const offline = new Error('fetch failed: The Internet connection appears to be offline.');
    offline.name = 'FetchError';
    expect(moneyWriteFailureMessage(offline)).toContain('may have been recorded');
  });
});
