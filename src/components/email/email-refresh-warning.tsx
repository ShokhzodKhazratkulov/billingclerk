"use client";

import { WarningCircle } from "@/components/kit/icons";
import { KitButton } from "@/components/kit/button";
import { cn } from "@/lib/utils";

export function EmailRefreshWarning({
  message,
  onRetry,
  className,
}: {
  message: string;
  onRetry: () => void | Promise<unknown>;
  className?: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "flex items-start gap-2 border-b bg-warning-bg px-3 py-2 text-xs text-warning",
        className
      )}
    >
      <WarningCircle className="mt-0.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        Showing saved email data. {message}
      </span>
      <KitButton
        type="button"
        size="xs"
        variant="ghost"
        className="shrink-0 text-warning"
        onClick={() => void onRetry()}
      >
        Retry
      </KitButton>
    </div>
  );
}
