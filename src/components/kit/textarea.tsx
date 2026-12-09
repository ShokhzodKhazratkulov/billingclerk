"use client";

import * as React from "react";
import { Input as AntdInput } from "antd";

import { cn } from "@/lib/utils";

export type TextareaProps = React.ComponentPropsWithoutRef<"textarea">;
type AntdTextAreaRef = React.ComponentRef<typeof AntdInput.TextArea>;

function isInvalid(
  value: React.AriaAttributes["aria-invalid"]
): boolean {
  return value !== undefined && value !== false && value !== "false";
}

/** Ant TextArea with native textarea props and ref identity preserved. */
const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  function Textarea(
    { className, "aria-invalid": ariaInvalid, ...props },
    forwardedRef
  ) {
    const handleRef = React.useCallback(
      (instance: AntdTextAreaRef | null) => {
        const textarea = instance?.resizableTextArea?.textArea ?? null;
        if (typeof forwardedRef === "function") {
          forwardedRef(textarea);
        } else if (forwardedRef) {
          forwardedRef.current = textarea;
        }
      },
      [forwardedRef]
    );

    return (
      <AntdInput.TextArea
        ref={handleRef}
        status={isInvalid(ariaInvalid) ? "error" : undefined}
        aria-invalid={ariaInvalid}
        data-slot="textarea"
        className={cn(
          "placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground border-input flex min-h-16 w-full min-w-0 rounded-md border bg-transparent px-3 py-2 text-base shadow-xs transition-[color,box-shadow] outline-none disabled:pointer-events-none disabled:cursor-not-allowed disabled:border-border disabled:bg-muted disabled:text-muted-foreground md:text-sm",
          "focus-visible:border-ring focus-visible:ring-ring focus-visible:ring-[3px]",
          "aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive",
          className
        )}
        {...props}
      />
    );
  }
);

export { Textarea };
