import { RouteSkeleton } from "@/components/kit/route-skeleton";

/** Route-shaped loading state — the report builder + templates stream on entry. */
export default function Loading() {
  return <RouteSkeleton cols={6} />;
}
