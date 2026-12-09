import { describe, expect, it } from 'vitest';
import { hydrationDecision } from './session-hydration';

/**
 * D-2026-0909-9 / C-81: the inspection screen re-hydrates from the durable
 * store whenever the loads snapshot refreshes, and during an upload drain the
 * store lags the driver's keystrokes. A re-hydration read "T" back into the
 * name state while the field still showed "Test Consignee", and Finish signed
 * the delivery with "T". These cases pin the rule that closes it.
 */
const OLDER = '2026-09-10T00:15:40.000Z';
const NEWER = '2026-09-10T00:15:41.000Z';

describe('hydrationDecision', () => {
  it('seeds everything on the first hydration of a session', () => {
    expect(
      hydrationDecision({
        firstHydration: true,
        stored: { signerName: 'Test Signer', updatedAt: OLDER },
        local: { signerName: '', sessionUpdatedAt: null, writesOutstanding: false },
      })
    ).toEqual({ seedSignerName: 'Test Signer', commitStored: true });
  });

  it('never overwrites a typed name with a store that lags it (the defect)', () => {
    const decision = hydrationDecision({
      firstHydration: false,
      stored: { signerName: 'T', updatedAt: OLDER },
      local: { signerName: 'Test Consignee', sessionUpdatedAt: NEWER, writesOutstanding: true },
    });
    expect(decision.seedSignerName).toBeNull();
    expect(decision.commitStored).toBe(false);
  });

  it('keeps a typed name even when the store is newer (a later write of the same value)', () => {
    const decision = hydrationDecision({
      firstHydration: false,
      stored: { signerName: 'Test Consignee', updatedAt: NEWER },
      local: { signerName: 'Test Consignee', sessionUpdatedAt: OLDER, writesOutstanding: false },
    });
    expect(decision.seedSignerName).toBeNull();
    expect(decision.commitStored).toBe(true);
  });

  it('seeds a stored name into an empty field on a later hydration (return to the screen)', () => {
    const decision = hydrationDecision({
      firstHydration: false,
      stored: { signerName: 'Test Signer', updatedAt: NEWER },
      local: { signerName: '', sessionUpdatedAt: OLDER, writesOutstanding: false },
    });
    expect(decision.seedSignerName).toBe('Test Signer');
    expect(decision.commitStored).toBe(true);
  });

  it('treats whitespace as untyped', () => {
    const decision = hydrationDecision({
      firstHydration: false,
      stored: { signerName: null, updatedAt: NEWER },
      local: { signerName: '   ', sessionUpdatedAt: OLDER, writesOutstanding: false },
    });
    expect(decision.seedSignerName).toBe('');
  });

  it('does not replace the screen session with a stored copy while writes are outstanding', () => {
    const decision = hydrationDecision({
      firstHydration: false,
      stored: { signerName: 'Test', updatedAt: NEWER },
      local: { signerName: 'Test', sessionUpdatedAt: OLDER, writesOutstanding: true },
    });
    expect(decision.commitStored).toBe(false);
  });
});
