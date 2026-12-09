import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A scoped summary, never a second dashboard above the working records. */
export function MetricStrip({ label, items, className }: {
  label: string;
  items: Array<{ label: string; value: ReactNode; detail?: ReactNode }>;
  className?: string;
}) {
  return <section aria-label={label} className={cn("rounded-lg border bg-card", className)}>
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <dl className="flex flex-1 flex-wrap items-center gap-x-6 gap-y-2">
        {items.map((item) => <div key={item.label} className="flex flex-wrap items-baseline gap-x-2">
          <dt className="text-xs text-muted-foreground">{item.label}</dt>
          <dd className="text-base font-semibold tabular-nums">{item.value}</dd>
          {item.detail && <dd className="text-xs text-muted-foreground">{item.detail}</dd>}
        </div>)}
      </dl>
    </div>
  </section>;
}
