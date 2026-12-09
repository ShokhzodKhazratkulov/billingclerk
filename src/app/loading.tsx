import { Skeleton } from "antd";

/**
 * Root loading boundary — instant feedback while any route segment's server
 * payload/bundle streams in (dashboard, dispatch, billing all fetch on entry).
 * One root file covers every route that doesn't define its own (the 6
 * families with their own page shape use kit/route-skeleton instead).
 */
export default function Loading() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center p-8" role="status" aria-label="Loading">
      <div className="w-full max-w-sm">
        <Skeleton active paragraph={{ rows: 3 }} />
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}
