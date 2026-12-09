import { RouteSkeleton } from "@/components/kit/route-skeleton";

/** Route-shaped loading state — the billing table streams on entry. */
export default function Loading() {
  return <RouteSkeleton cols={8} className="max-w-[1600px]" />;
}
