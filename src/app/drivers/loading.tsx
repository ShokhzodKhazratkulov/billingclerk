import { RouteSkeleton } from "@/components/kit/route-skeleton";

/** Route-shaped loading state — the driver rail + profiles stream on entry. */
export default function Loading() {
  return <RouteSkeleton cols={4} />;
}
