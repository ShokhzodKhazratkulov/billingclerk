"use client";

import Link from "next/link";
import { ArrowRight, type Icon } from "@/components/kit/icons";
import { Card } from "@/components/kit/card";
import { InfoHint } from "@/components/kit/info-hint";
import type { Hint } from "@/lib/dashboard-hints";
import { cn } from "@/lib/utils";

/** A compact route into an existing exception category. Counts and any
 * amounts are supplied by the dashboard's unchanged metric derivations. */
export function DashboardExceptionCard({ icon: ExceptionIcon, count, label, href, tone, amount, hint }: {
  icon: Icon;
  count: number;
  label: string;
  href: string;
  tone: "warning" | "info" | "danger";
  amount?: string;
  hint?: Hint;
}) {
  const toneClass = tone === "danger" ? "text-danger" : tone === "warning" ? "text-warning" : "text-primary";

  return (
    <Card className="gap-2 p-3 shadow-none">
      <div className="flex min-w-0 items-center gap-2">
        <ExceptionIcon aria-hidden className={cn("size-4 shrink-0", toneClass)} />
        <p className="flex min-w-0 items-center gap-1 text-sm font-medium leading-5">
          {label}{hint && <InfoHint what={hint.what} why={hint.why} label={label} />}
        </p>
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="text-xl font-semibold tabular-nums">{count}</span>
          {amount && <span className="text-xs text-muted-foreground tabular-nums">{amount}</span>}
        </div>
        <Link href={href} aria-label={`View ${label}`} className="inline-flex min-h-8 items-center gap-1 rounded text-xs font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
          View <ArrowRight aria-hidden className="size-3" />
        </Link>
      </div>
    </Card>
  );
}
