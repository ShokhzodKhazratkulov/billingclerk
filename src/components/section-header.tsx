import * as React from "react";
import type { Icon as CommandIcon } from "@/components/kit/icons";

/**
 * Shared section header — the icon-in-a-box + title + optional subtitle idiom that
 * was duplicated across page.tsx / dispatch-board / billing-view. One copy so the
 * box size, radius, and type scale never drift between sections.
 */
export function SectionHeader({
  icon: Icon,
  title,
  subtitle,
}: {
  icon: CommandIcon;
  title: string;
  subtitle?: string;
}) {
  return (
    <div className="flex items-center gap-2 mb-3">
      <div className="size-8 rounded-lg bg-muted flex items-center justify-center text-muted-foreground border">
        <Icon size={20} weight="light" aria-hidden="true" />
      </div>
      <div>
        <h3 className="text-sm font-semibold text-foreground leading-none">{title}</h3>
        {subtitle && <p className="text-xs text-muted-foreground mt-1.5">{subtitle}</p>}
      </div>
    </div>
  );
}
