import { RouteSkeleton } from "@/components/kit/route-skeleton";

/** Route-shaped loading state — the contact book streams on entry. */
export default function Loading() {
  return <RouteSkeleton cols={5} />;
}
