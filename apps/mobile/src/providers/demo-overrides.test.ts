import { describe, expect, it } from 'vitest';
import { demoLoads } from '@/domain/fixtures';
import { withDemoSignatureOverride } from '@/domain/demo-signatures';
import { runDemoWorkflow } from '@/domain/demo-workflow';
import { ApiRequestError } from '@/lib/api-error';
import { DemoLoadOverridesStore } from './demo-overrides';

// The multi-vehicle demo fixture: vehicle-005a is already pickup-signed,
// vehicle-005d is waived, and vehicle-005b/005c still owe pickup evidence.
// `load.workflow.nextCommand` is `confirm-pickup-inspection`, so signing the
// last two and confirming is exactly the driver's real path through it.
const load = demoLoads.find((candidate) => candidate.id === 'load-005');
if (!load) throw new Error('Fixture load-005 is required for this test.');

describe('DemoLoadOverridesStore — M-32 sign-then-confirm race', () => {
  it('lets confirm-workflow see a signature committed earlier in the SAME tick', () => {
    const store = new DemoLoadOverridesStore();
    const at = '2026-09-08T00:00:00.000Z';

    // Two `sign-inspection` commands, back to back, exactly as the offline
    // sync loop fires them with no render between them.
    for (const vehicleId of ['vehicle-005b', 'vehicle-005c']) {
      store.commit((previous) =>
        withDemoSignatureOverride(previous, store.readLoad(load), {
          loadId: load.id,
          vehicleId,
          phase: 'Pickup',
          at,
        })
      );
    }

    // `confirm-workflow`, in the SAME synchronous pass: no render occurred
    // between the loop above and this call, so a caller reading a `useMemo`
    // `loads` snapshot instead of the store would still see load-005 with
    // only vehicle-005a signed.
    const readyLoad = store.readLoad(load);
    if (!readyLoad) throw new Error('load-005 must resolve from the store.');
    expect(() =>
      runDemoWorkflow(readyLoad, 'confirm-pickup-inspection', undefined, at)
    ).not.toThrow();
  });

  it('is the actual race: the SAME sequence over the stale (pre-commit) load refuses inspection_missing', () => {
    // This is what the bug looked like: `executeWorkflow`'s demo branch read
    // `loads.find(...)` — a closure over the LAST commit — instead of the
    // store. Confirming against the pre-signature load reproduces exactly
    // the refusal M-32 measured on the simulator (store dump: all uploads
    // done, sign-inspection done, signedAt set, and confirm-workflow still
    // answered `inspection_missing`).
    const at = '2026-09-08T00:00:00.000Z';
    let caught: unknown;
    try {
      runDemoWorkflow(load, 'confirm-pickup-inspection', undefined, at);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiRequestError);
    expect((caught as ApiRequestError).reason).toBe('inspection_missing');
  });

  it('readLoad merges the override on top of the base fixture without mutating it', () => {
    const store = new DemoLoadOverridesStore();
    store.commit((previous) =>
      withDemoSignatureOverride(previous, load, {
        loadId: load.id,
        vehicleId: 'vehicle-005b',
        phase: 'Pickup',
        at: '2026-09-08T00:00:00.000Z',
      })
    );
    expect(store.readLoad(load)?.inspections).toHaveLength(2);
    // The fixture module's own array is untouched — a second, independent
    // store (a second demo session) starts from the same base.
    expect(load.inspections).toHaveLength(1);
  });

  it('readLoad returns undefined for an unknown load without throwing', () => {
    const store = new DemoLoadOverridesStore();
    expect(store.readLoad(undefined)).toBeUndefined();
  });
});
