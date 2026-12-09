import * as React from "react";
import type { Icon as CommandIcon } from "@/components/kit/icons";
import { Card } from "@/components/kit/card";
import { cn } from "@/lib/utils";

/**
 * THE shared empty / zero-state (Phase 2b merged the two prior versions —
 * this file's inline zone variant and query-state's dashed page card — into
 * one component; keep it single).
 *
 * variant="inline" (default): centered icon-in-muted-circle + title + muted
 * description — the dashboard-zone zero state ("nothing here yet", not a
 * broken render).
 * variant="card": the page-level dashed Card (billing's "No Billing Records
 * Found" look) — big py-32 canvas for a whole empty view.
 * `action` renders a CTA under the text in either variant so an empty state
 * can point somewhere instead of dead-ending.
 */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  variant = "inline",
  className,
}: {
  icon?: CommandIcon;
  title: string;
  description?: string;
  action?: React.ReactNode;
  variant?: "inline" | "card";
  className?: string;
}) {
  const inline = variant === "inline";
  const body = (
    <div
      className={cn(
        "flex flex-col items-center justify-center text-center",
        inline && "py-8 px-4"
      )}
    >
      {Icon && (
        <div
          className={
            inline
              ? "size-11 rounded-full bg-muted/40 flex items-center justify-center text-muted-foreground mb-4"
              : "mx-auto mb-4 text-muted-foreground"
          }
        >
          <Icon size={inline ? 24 : 40} weight="light" aria-hidden="true" />
        </div>
      )}
      <h3
        className={cn(
          "font-semibold text-foreground",
          inline ? "text-base leading-none" : "text-sm"
        )}
      >
        {title}
      </h3>
      {description && (
        <p
          className={cn(
            "text-muted-foreground mt-2",
            inline ? "text-sm max-w-xs" : "text-xs"
          )}
        >
          {description}
        </p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );

  if (variant === "card") {
    return (
      <Card className={cn("py-12 text-center bg-card", className)}>
        {body}
      </Card>
    );
  }
  return className ? <div className={className}>{body}</div> : body;
}
