"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

export interface SeparatorProps
  extends React.ComponentPropsWithoutRef<"div"> {
  orientation?: "horizontal" | "vertical";
  /** Decorative separators stay out of the accessibility tree. */
  decorative?: boolean;
}

/**
 * A native separator preserves Radix's decorative-by-default contract. antd
 * Divider always exposes separator semantics, which would announce purely
 * visual rules throughout dense cards and forms.
 */
const Separator = React.forwardRef<HTMLDivElement, SeparatorProps>(
  function Separator(
    {
      className,
      orientation = "horizontal",
      decorative = true,
      ...props
    },
    ref
  ) {
    return (
      <div
        ref={ref}
        data-slot="separator"
        data-orientation={orientation}
        role={decorative ? "none" : "separator"}
        aria-orientation={decorative ? undefined : orientation}
        className={cn(
          "shrink-0 bg-border data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-px",
          className
        )}
        {...props}
      />
    );
  }
);

export { Separator };
