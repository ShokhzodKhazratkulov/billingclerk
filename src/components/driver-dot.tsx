/**
 * Compact per-driver color identity — a small filled circle for table/list rows
 * where a full DriverAvatar (initials chip) is too heavy. Same color authority
 * as everywhere else (src/lib/driver-colors.ts): the SAME driver id always
 * hashes to the SAME palette slot, so a driver's identity color matches across
 * the dispatch week board, DriverAvatar, and this dot — one hash, never a
 * second one reimplemented here.
 *
 * Presentational only — no server imports, safe for any client component
 * (C-8). Purely decorative next to a driver name, so it's aria-hidden; the
 * name text itself remains the accessible label.
 */
import { getDriverColor } from "@/lib/driver-colors";
import { cn } from "@/lib/utils";

const SIZE_CLASS = {
  sm: "size-2",
  md: "size-2.5",
} as const;

export function DriverDot({
  driverId,
  size = "sm",
  className,
}: {
  /** The hash seed — a driver's id, so color survives a name change. */
  driverId: string;
  size?: keyof typeof SIZE_CLASS;
  className?: string;
}) {
  const color = getDriverColor(driverId);
  return (
    <span
      aria-hidden="true"
      className={cn("inline-block shrink-0 rounded-full", SIZE_CLASS[size], color.bg, className)}
    />
  );
}
