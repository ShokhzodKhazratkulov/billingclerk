"use client";

import * as React from "react";
import { Input as AntdInput, type InputRef } from "antd";

import { cn } from "@/lib/utils";

export type InputUISize = "sm" | "default" | "lg";

export interface InputVariantOptions {
  uiSize?: InputUISize | null;
  className?: string;
}

const INPUT_SIZE_CLASS: Record<InputUISize, string> = {
  sm: "file:h-6 file:text-xs",
  default: "file:h-7 file:text-sm",
  lg: "file:h-8 file:text-sm",
};

const ANTD_INPUT_SIZE: Record<InputUISize, "small" | "medium" | "large"> = {
  sm: "small",
  default: "medium",
  lg: "large",
};

/** CVA-compatible callable retained for the existing exported API. */
function inputVariants(options: InputVariantOptions = {}): string {
  const uiSize = options.uiSize ?? "default";
  return cn(
    "file:text-foreground selection:bg-primary selection:text-primary-foreground flex w-full min-w-0 shadow-xs transition-[color,box-shadow] outline-none file:inline-flex file:border-0 file:bg-transparent file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed",
    INPUT_SIZE_CLASS[uiSize],
    options.className
  );
}

export interface InputProps
  extends Omit<
    React.ComponentPropsWithoutRef<"input">,
    "size" | "prefix"
  > {
  uiSize?: InputUISize | null;
}

function isInvalid(
  value: React.AriaAttributes["aria-invalid"]
): boolean {
  return value !== undefined && value !== false && value !== "false";
}

/**
 * Ant Input with the house `uiSize` and native-ref contracts preserved.
 * RHF register callbacks receive the real `<input>`, not antd's InputRef.
 */
const Input = React.forwardRef<HTMLInputElement, InputProps>(function Input(
  { className, type, uiSize = "default", "aria-invalid": ariaInvalid, ...props },
  forwardedRef
) {
  const handleRef = React.useCallback(
    (instance: InputRef | null) => {
      const input = instance?.input ?? null;
      if (typeof forwardedRef === "function") {
        forwardedRef(input);
      } else if (forwardedRef) {
        forwardedRef.current = input;
      }
    },
    [forwardedRef]
  );

  const resolvedSize = uiSize ?? "default";

  return (
    <AntdInput
      ref={handleRef}
      type={type}
      size={ANTD_INPUT_SIZE[resolvedSize]}
      status={isInvalid(ariaInvalid) ? "error" : undefined}
      aria-invalid={ariaInvalid}
      data-slot="input"
      data-ui-size={resolvedSize}
      className={cn(
        inputVariants({ uiSize: resolvedSize }),
        "focus-visible:ring-ring focus-visible:ring-[3px]",
        className
      )}
      {...props}
    />
  );
});

export { Input, inputVariants };
