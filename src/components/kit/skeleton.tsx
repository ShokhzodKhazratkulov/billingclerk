"use client";

import * as React from "react";
import { Skeleton as AntdSkeleton } from "antd";

import { cn } from "@/lib/utils";

export interface SkeletonProps
  extends React.ComponentPropsWithoutRef<"div"> {
  active?: boolean;
}

/**
 * Generic one-box skeleton. The wrapper owns the loading announcement and the
 * caller's dimensions; Ant Skeleton.Node fills it as a purely visual shimmer.
 */
const Skeleton = React.forwardRef<HTMLDivElement, SkeletonProps>(
  function Skeleton(
    {
      className,
      active = true,
      role = "status",
      "aria-label": ariaLabel = "Loading",
      ...props
    },
    ref
  ) {
    return (
      <div
        ref={ref}
        data-slot="skeleton"
        role={role}
        aria-label={ariaLabel}
        className={cn(
          "relative overflow-hidden rounded-md bg-muted",
          className
        )}
        {...props}
      >
        <div aria-hidden="true" className="absolute inset-0">
          <AntdSkeleton.Node
            active={active}
            className="size-full"
            styles={{
              root: { display: "block", width: "100%", height: "100%" },
              content: { width: "100%", height: "100%" },
            }}
          />
        </div>
      </div>
    );
  }
);

export { Skeleton };
