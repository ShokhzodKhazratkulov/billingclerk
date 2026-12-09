import { RouteSkeleton } from "@/components/kit/route-skeleton";

/** Route-shaped loading state — the dispatch load table streams on entry. */
export default function Loading() {
  return <RouteSkeleton cols={12} className="max-w-[1600px]" />;
}
