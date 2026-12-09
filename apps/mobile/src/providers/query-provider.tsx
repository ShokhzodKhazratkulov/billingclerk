import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type PropsWithChildren } from 'react';

export function AppQueryProvider({ children }: PropsWithChildren) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            retry: 1,
            refetchOnReconnect: true,
            // THE ROOT CAUSE of "Couldn't load your workspace" while offline.
            //
            // React Query's default is `networkMode: 'online'`, which does not
            // mean "fail when offline" — it means **do not run the query at
            // all**. `canFetch()` in query-core/retryer.js reads
            // `(networkMode ?? "online") === "online" ? onlineManager.isOnline()
            // : true`, so an offline device leaves every query at
            // `status: 'pending'`, `fetchStatus: 'paused'`: no data, and
            // crucially NO ERROR, indefinitely.
            //
            // That made this app's entire offline design unreachable. The
            // snapshot fallback lives inside `queryFn`, and `queryFn` never
            // executed — so `cachedApiRequest`, the FetchError guard, and the
            // request deadline were all dead code on a cold offline launch. It
            // also stranded `isReady`, which requires data OR error and was
            // handed neither, leaving the session error as the only signal and
            // the fatal screen as the only outcome.
            //
            // 'always' runs the query regardless of connectivity, which is
            // correct HERE because every offline-critical read goes through
            // `cachedApiRequest`: it attempts the network, and on a transport
            // failure serves the on-disk snapshot. The app wants the attempt
            // and the fallback, never the pause.
            networkMode: 'always',
          },
          mutations: {
            // Same reasoning for writes: the offline outbox queues and retries
            // by HTTP status, so a paused mutation would silently never enter
            // that queue.
            networkMode: 'always',
          },
        },
      })
  );

  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

