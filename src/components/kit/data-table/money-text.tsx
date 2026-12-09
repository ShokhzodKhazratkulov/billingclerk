/**
 * Money display cell — tabular-nums right-aligned, reusing the house `.num`
 * utility (globals.css) rather than inventing new CSS. Consumers still pass
 * `meta.export` for CSV cents→dollars (that hook is orthogonal to display).
 */
import { cn } from "@/lib/utils";
import { formatUSD, type Cents } from "@/lib/money";

export function MoneyText({
  cents,
  className,
}: {
  cents: Cents | null | undefined;
  className?: string;
}) {
  return <span className={cn("num block", className)}>{formatUSD(cents)}</span>;
}
