"use client";

import * as React from "react";
import { Tag, type TagProps } from "antd";

import { cn } from "@/lib/utils";

export type BadgeVariant =
  | "default"
  | "secondary"
  | "neutral"
  | "success"
  | "warning"
  | "error"
  | "info"
  | "outline";

export interface BadgeVariantOptions {
  variant?: BadgeVariant | null;
  className?: string;
}

const BADGE_BASE_CLASS =
  "inline-flex items-center justify-center rounded-md border px-2 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-4 gap-2 [&>svg]:pointer-events-none focus-visible:border-ring focus-visible:ring-ring focus-visible:ring-[3px] transition-[color,box-shadow] overflow-hidden";

const BADGE_VARIANT_CLASS: Record<BadgeVariant, string> = {
  default: "border-transparent bg-primary text-primary-foreground",
  secondary: "border-transparent bg-secondary text-secondary-foreground",
  neutral: "border-border bg-muted text-muted-foreground",
  success: "border-transparent bg-success-bg text-success",
  warning: "border-transparent bg-warning-bg text-warning",
  error: "border-transparent bg-danger-bg text-danger",
  info: "border-transparent bg-primary/10 text-primary",
  outline: "text-foreground",
};

const BADGE_TAG_PROPS: Record<
  BadgeVariant,
  Pick<TagProps, "color" | "variant">
> = {
  default: { color: "processing", variant: "solid" },
  secondary: { variant: "filled" },
  neutral: { variant: "filled" },
  success: { color: "success", variant: "filled" },
  warning: { color: "warning", variant: "filled" },
  error: { color: "error", variant: "filled" },
  info: { color: "processing", variant: "filled" },
  outline: { variant: "outlined" },
};

/** Callable export retained in place of the old CVA instance. */
function badgeVariants(options: BadgeVariantOptions = {}): string {
  const variant = options.variant ?? "neutral";
  return cn(
    BADGE_BASE_CLASS,
    BADGE_VARIANT_CLASS[variant],
    options.className
  );
}

export interface BadgeProps extends React.ComponentPropsWithoutRef<"span"> {
  variant?: BadgeVariant | null;
  /** Preserve the one anchor-composition call site without Radix Slot. */
  asChild?: boolean;
}

type SlottableBadgeProps = React.HTMLAttributes<HTMLElement> & {
  "data-slot"?: string;
};

function Badge({
  className,
  variant = "neutral",
  asChild = false,
  style,
  children,
  ...props
}: BadgeProps) {
  const resolvedVariant = variant ?? "neutral";
  const mergedStyle: React.CSSProperties = {
    marginInlineEnd: 0,
    ...style,
  };

  if (asChild) {
    const child = React.Children.only(children);
    if (!React.isValidElement<SlottableBadgeProps>(child)) {
      throw new Error("Badge with asChild requires one React element child");
    }

    return React.cloneElement(child, {
      ...props,
      "data-slot": "badge",
      className: cn(
        badgeVariants({ variant: resolvedVariant, className }),
        child.props.className
      ),
      style: { ...mergedStyle, ...child.props.style },
    });
  }

  const tagProps = BADGE_TAG_PROPS[resolvedVariant];
  return (
    <Tag
      {...tagProps}
      data-slot="badge"
      className={cn(BADGE_BASE_CLASS, className)}
      style={mergedStyle}
      {...props}
    >
      {children}
    </Tag>
  );
}

export { Badge, badgeVariants };
