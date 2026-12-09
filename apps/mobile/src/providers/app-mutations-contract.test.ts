import { describe, expect, it, vi } from 'vitest';
import {
  MUTATION_INVALIDATION_TIMING,
  invalidationLifecycleHook,
} from './app-mutations-contract';

describe('MUTATION_INVALIDATION_TIMING', () => {
  it('F7: workflowMutation invalidates on settle, not only success — a lost-response 409 dead loop can only be broken by an error-path refetch', () => {
    expect(MUTATION_INVALIDATION_TIMING.workflowMutation).toBe('onSettled');
  });

  it('delayMutation matches its web sibling (use-load-delay.ts) and invalidates on settle', () => {
    expect(MUTATION_INVALIDATION_TIMING.delayMutation).toBe('onSettled');
  });

  it('assignmentMutation stays success-only: retrying the same driverId is a no-op, not a precondition mismatch', () => {
    expect(MUTATION_INVALIDATION_TIMING.assignmentMutation).toBe('onSuccess');
  });

  it('vehicleExceptionMutation stays success-only: the server replays the existing exception on retry instead of rejecting', () => {
    expect(MUTATION_INVALIDATION_TIMING.vehicleExceptionMutation).toBe(
      'onSuccess'
    );
  });

  it('driverStatusMutation stays success-only: an Active/Inactive toggle has no state precondition to go stale against', () => {
    expect(MUTATION_INVALIDATION_TIMING.driverStatusMutation).toBe(
      'onSuccess'
    );
  });
});

describe('invalidationLifecycleHook', () => {
  it('wires an onSettled-policed mutation so invalidate runs on ERROR, with no onSuccess key at all', () => {
    const invalidate = vi.fn();
    const hook = invalidationLifecycleHook('workflowMutation', invalidate);

    expect('onSettled' in hook).toBe(true);
    expect('onSuccess' in hook).toBe(false);
    (hook as { onSettled: () => unknown }).onSettled();
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('wires an onSuccess-policed mutation with no onSettled key at all', () => {
    const invalidate = vi.fn();
    const hook = invalidationLifecycleHook('assignmentMutation', invalidate);

    expect('onSuccess' in hook).toBe(true);
    expect('onSettled' in hook).toBe(false);
    (hook as { onSuccess: () => unknown }).onSuccess();
    expect(invalidate).toHaveBeenCalledTimes(1);
  });
});
