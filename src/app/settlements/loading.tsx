import { RouteSkeleton } from "@/components/kit/route-skeleton";

/** Route-shaped loading state — the settlement history table streams on entry. */
export default function Loading() {
  return <RouteSkeleton cols={6} />;
}
