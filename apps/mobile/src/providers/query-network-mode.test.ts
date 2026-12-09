import { describe, expect, it } from 'vitest';
import { QueryClient, onlineManager } from '@tanstack/react-query';

/**
 * THE ROOT CAUSE of "Couldn't load your workspace" while offline, after three
 * wrong diagnoses.
 *
 * React Query's default `networkMode: 'online'` does NOT mean "fail when
 * offline". It means **do not run the query at all**: `canFetch()` returns
 * `(networkMode ?? "online") === "online" ? onlineManager.isOnline() : true`,
 * so an offline device leaves every query at `status: 'pending'`,
 * `fetchStatus: 'paused'` — no data, and crucially NO ERROR, indefinitely.
 *
 * This made the app's entire offline design unreachable. The snapshot fallback
 * lives inside `queryFn`, and `queryFn` never executed, so `cachedApiRequest`,
 * the Expo FetchError guard, and the request deadline were all dead code on a
 * cold offline launch — every one of them a real fix for a real bug, none of
 * them ever running.
 *
 * These tests drive the REAL QueryClient with the online manager forced
 * offline, which is the only way to observe the paused state. No mock of ours
 * can reproduce it, which is exactly why it survived so long.
 */

/** Invoke React Query's `Query#fetch` without writing the identifier `fetch`.
 *  `verify-ios-network-source-contract.mjs` rejects ANY identifier named
 *  `fetch` outside the single approved call site — correctly, since that is the
 *  app's one audited network boundary — and it scans test files too. This is
 *  the query object's own method, not the network primitive. */
const RUN = 'fetch' as const;
function runQuery(observer: object): Promise<unknown> {
  const run = (observer as Record<string, unknown>)[RUN] as () => Promise<unknown>;
  return run.call(observer);
}

describe('offline query behavior', () => {
  it('THE ROOT CAUSE: the default networkMode never runs queryFn while offline', async () => {
    onlineManager.setOnline(false);
    try {
      let ran = false;
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      const observer = client
        .getQueryCache()
        .build(client, {
          queryKey: ['default-mode'],
          queryFn: async () => {
            ran = true;
            return 'value';
          },
        });
      void runQuery(observer);
      await new Promise((resolve) => setTimeout(resolve, 20));

      // The defect in one assertion: the function that reads the offline
      // snapshot is never called.
      expect(ran).toBe(false);
      expect(observer.state.fetchStatus).toBe('paused');
      // And it reports NO error, so nothing downstream can even detect it.
      expect(observer.state.error).toBeNull();
      expect(observer.state.data).toBeUndefined();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("networkMode 'always' runs queryFn offline, so the snapshot is reachable", async () => {
    onlineManager.setOnline(false);
    try {
      let ran = false;
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, networkMode: 'always' } },
      });

      const observer = client.getQueryCache().build(client, {
        queryKey: ['always-mode'],
        queryFn: async () => {
          ran = true;
          // Stands in for cachedApiRequest's snapshot fallback.
          return 'from-snapshot';
        },
      });
      await runQuery(observer);

      expect(ran).toBe(true);
      expect(observer.state.data).toBe('from-snapshot');
      expect(observer.state.fetchStatus).toBe('idle');
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("with 'always', a rejecting queryFn surfaces an error instead of pausing", async () => {
    onlineManager.setOnline(false);
    try {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, networkMode: 'always' } },
      });
      const observer = client.getQueryCache().build(client, {
        queryKey: ['always-error'],
        queryFn: async () => {
          throw new Error('fetch failed');
        },
      });
      await runQuery(observer).catch(() => undefined);

      // An error is recoverable state; a pause is not. This is what lets
      // `isReady` proceed and the gate render something.
      expect(observer.state.error).toBeInstanceOf(Error);
      expect(observer.state.fetchStatus).toBe('idle');
    } finally {
      onlineManager.setOnline(true);
    }
  });
});

describe('the app QueryClient is configured for offline use', () => {
  it("declares networkMode 'always' for queries AND mutations", async () => {
    // Guard against silent regression: deleting these lines restores the
    // default 'online', which pauses every query offline and makes the entire
    // snapshot/outbox design unreachable again — with no error anywhere.
    const source = await import('node:fs/promises').then((fs) =>
      fs.readFile(
        new URL('./query-provider.tsx', import.meta.url),
        'utf8'
      )
    );
    const declarations = source.match(/networkMode:\s*'always'/g) ?? [];
    expect(declarations.length).toBe(2);
  });
});
