import { describe, expect, it, vi } from 'vitest';
import { createPullToRefresh } from './use-pull-to-refresh';

/**
 * Pure-controller tests — no react/react-native import, so these run in
 * plain node. `usePullToRefresh` (the React binding) is covered indirectly
 * by the screen guard; the state-machine guarantees below are the part
 * worth pinning directly.
 */

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('createPullToRefresh', () => {
  it('sets refreshing true while the refetch is in flight, false after it resolves', async () => {
    const d = deferred<void>();
    const refetch = vi.fn(() => d.promise);
    const setRefreshing = vi.fn();

    const onRefresh = createPullToRefresh(refetch, setRefreshing);
    const pending = onRefresh();

    expect(setRefreshing).toHaveBeenCalledWith(true);
    expect(setRefreshing).not.toHaveBeenCalledWith(false);

    d.resolve();
    await pending;

    expect(setRefreshing).toHaveBeenLastCalledWith(false);
  });

  it('sets refreshing false after a rejected refetch, and does not throw', async () => {
    const d = deferred<void>();
    const refetch = vi.fn(() => d.promise);
    const setRefreshing = vi.fn();

    const onRefresh = createPullToRefresh(refetch, setRefreshing);
    const pending = onRefresh();

    d.reject(new Error('network down'));

    await expect(pending).resolves.toBeUndefined();
    expect(setRefreshing).toHaveBeenLastCalledWith(false);
  });

  it('ignores an overlapping pull while one is already in flight', async () => {
    const d = deferred<void>();
    const refetch = vi.fn(() => d.promise);
    const setRefreshing = vi.fn();

    const onRefresh = createPullToRefresh(refetch, setRefreshing);
    const first = onRefresh();
    const second = onRefresh(); // ignored: refetch already running

    d.resolve();
    await Promise.all([first, second]);

    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('calls refetch exactly once per accepted (non-overlapping) pull', async () => {
    const refetch = vi.fn(() => Promise.resolve());
    const setRefreshing = vi.fn();
    const onRefresh = createPullToRefresh(refetch, setRefreshing);

    await onRefresh();
    await onRefresh();
    await onRefresh();

    expect(refetch).toHaveBeenCalledTimes(3);
  });
});
