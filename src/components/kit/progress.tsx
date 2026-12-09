"use client";

import * as React from "react";
import { Progress as AntdProgress } from "antd";

import { cn } from "@/lib/utils";

export interface ProgressProps
  extends Omit<React.ComponentPropsWithoutRef<"div">, "children"> {
  value?: number | null;
  max?: number;
  getValueLabel?: (value: number, max: number) => string;
}

const DEFAULT_MAX = 100;

function validMax(max: number | undefined): number {
  return typeof max === "number" && Number.isFinite(max) && max > 0
    ? max
    : DEFAULT_MAX;
}

function validValue(value: number | null | undefined, max: number): number | null {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= max
    ? value
    : null;
}

function defaultGetValueLabel(value: number, max: number): string {
  return `${Math.round((value / max) * 100)}%`;
}

/**
 * Ant's line renderer with Radix's value/max accessibility contract retained.
 * The Ant progressbar is inside an aria-hidden visual subtree so assistive
 * technology encounters exactly one status with the caller's real maximum.
 */
const Progress = React.forwardRef<HTMLDivElement, ProgressProps>(
  function Progress(
    {
      className,
      value: valueProp = null,
      max: maxProp,
      getValueLabel = defaultGetValueLabel,
      ...props
    },
    ref
  ) {
    const max = validMax(maxProp);
    const value = validValue(valueProp, max);
    const percent = value === null ? 0 : (value / max) * 100;
    const state =
      value === null ? "indeterminate" : value === max ? "complete" : "loading";

    return (
      <div
        ref={ref}
        data-slot="progress"
        data-state={state}
        data-value={value ?? undefined}
        data-max={max}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value ?? undefined}
        aria-valuetext={value === null ? undefined : getValueLabel(value, max)}
        className={cn(
          "relative h-2 w-full overflow-hidden rounded-full bg-muted",
          className
        )}
        {...props}
      >
        <div aria-hidden="true" className="absolute inset-0 leading-none">
          <AntdProgress
            percent={percent}
            showInfo={false}
            size={["100%", 8]}
            className="block size-full leading-none"
          />
        </div>
      </div>
    );
  }
);

export { Progress };
