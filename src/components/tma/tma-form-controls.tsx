import * as React from "react";
import { cn } from "@/lib/utils";

/** Native controls for the TMA/inspection capture tree. No desktop Ant seam. */
export const Input = React.forwardRef<
  HTMLInputElement,
  Omit<React.ComponentPropsWithoutRef<"input">, "size"> & {
    uiSize?: "sm" | "default" | "lg";
  }
>(function Input({ className, uiSize = "default", ...props }, ref) {
  return (
    <input
      ref={ref}
      data-slot="input"
      className={cn(
        "placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground border-input flex w-full min-w-0 rounded-md border bg-transparent px-3 py-1 text-base shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-muted md:text-sm aria-invalid:border-destructive",
        uiSize === "sm" ? "h-8" : uiSize === "lg" ? "h-11" : "h-9",
        className
      )}
      {...props}
    />
  );
});

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.ComponentPropsWithoutRef<"textarea">
>(function Textarea({ className, ...props }, ref) {
  return (
    <textarea
      ref={ref}
      data-slot="textarea"
      className={cn(
        "placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground border-input flex min-h-16 w-full min-w-0 rounded-md border bg-transparent px-3 py-2 text-base shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-muted md:text-sm aria-invalid:border-destructive",
        className
      )}
      {...props}
    />
  );
});
