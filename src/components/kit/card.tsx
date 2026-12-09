"use client";

import * as React from "react";
import { Card as AntdCard } from "antd";

import { cn } from "@/lib/utils";

export type CardProps = React.ComponentPropsWithoutRef<"div">;

/**
 * Product Card boundary. Ant owns the surface, border, radius, and shadow;
 * `display: contents` keeps existing card children on the root's layout grid
 * without maintaining a second visual implementation.
 *
 * Because the body is `display: contents`, Ant's own 24px body padding never
 * renders — the root className is the ONLY carrier of a Card's inset, so the
 * default `px-6 py-6` lives here. `cn` is twMerge: a call site's `p-*`/`px-*`
 * replaces the default, and a full-bleed card whose children own their inset
 * opts out with an explicit `p-0`/`px-0` (a bare `py-0` does not cancel `px-6`).
 * `primitives-contract.test.ts` pins all four behaviors.
 */
const Card = React.forwardRef<HTMLDivElement, CardProps>(function Card(
  { className, children, title: nativeTitle, ...props },
  ref
) {
  return (
    <AntdCard
      ref={ref}
      data-slot="card"
      variant="outlined"
      styles={{ body: { display: "contents" } }}
      className={cn(
        "flex flex-col gap-6 px-6 py-6 text-card-foreground",
        className
      )}
      {...props}
    >
      {nativeTitle ? (
        <div title={nativeTitle} className="contents">
          {children}
        </div>
      ) : (
        children
      )}
    </AntdCard>
  );
});

export { Card };
