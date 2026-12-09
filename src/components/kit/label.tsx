"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * Native labels are the compatibility-safe Ant Design field label seam.
 * The app deliberately does not use antd Form (BD-5), so a real `<label>`
 * keeps htmlFor/nesting, click-to-focus, and screen-reader naming intact.
 */
const Label = React.forwardRef<
  HTMLLabelElement,
  React.ComponentPropsWithoutRef<"label">
>(function Label({ className, ...props }, ref) {
  return (
    // The adapter accepts either htmlFor or a nested control from its caller.
    // eslint-disable-next-line jsx-a11y/label-has-associated-control
    <label
      ref={ref}
      data-slot="label"
      className={cn(
        "flex items-center gap-2 text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:text-muted-foreground peer-disabled:cursor-not-allowed peer-disabled:text-muted-foreground",
        className
      )}
      {...props}
    />
  );
});

export { Label };
