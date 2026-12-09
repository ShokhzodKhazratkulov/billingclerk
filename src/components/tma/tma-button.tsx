/**
 * antd migration plan §5 P8 / BD-17 — TMA-local Button fork.
 *
 * TMA never gets antd (plan BD-2): the driver TMA tree is styled entirely
 * through `.tma-root [data-slot="button"][data-variant]` CSS (see
 * src/app/globals.css around line 661) and e2e (e2e/tma-ui.spec.ts) asserts
 * that exact attribute contract + the resulting computed background color
 * directly. This file is a byte-for-byte fork of src/components/ui/button.tsx
 * with radix `Slot`/`asChild` stripped — grep-verified none of the 3 TMA
 * call sites (capture-screen.tsx, load-detail-rows.tsx, load-detail.tsx) pass
 * `asChild`, so the composition escape hatch has no consumer here to break.
 *
 * ZERO SERVER IMPORTS (C-8), ZERO ANTD IMPORTS, and ZERO CVA: this module
 * must never pull the desktop design system into the TMA capture tree.
 *
 * DELIBERATELY NOT the house ui/button.tsx: BD-1 deletes the radix-era kit at
 * P9, but BD-17 exempts `src/components/tma/**` from that demolition (and
 * from the burndown denominator in src/lib/antd-migration-guard.test.ts) —
 * this fork is what TMA keeps importing instead.
 */
import * as React from "react"
import { CircleNotch } from "@phosphor-icons/react"

import { cn } from "@/lib/utils"

type ButtonVariant = "default" | "outline" | "secondary" | "ghost" | "destructive" | "link"
type ButtonSize = "default" | "xs" | "sm" | "lg" | "icon" | "icon-xs" | "icon-sm" | "icon-lg"

const BASE = "group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring active:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"

const VARIANT: Record<ButtonVariant, string> = {
        default: "bg-primary text-primary-foreground hover:bg-primary/80",
        outline:
          "border-border bg-background hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
        ghost:
          "hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:hover:bg-muted/50",
        destructive:
          // danger TEXT tokens (theme-aware: red-700-on-red-50 light / red-400-on-
          // dark-tint dark, both >4.5:1) — text-destructive on bg-destructive/10
          // measured under AA. Hover deepens the tint without touching the text.
          "bg-danger-bg text-danger hover:bg-danger/15 focus-visible:border-danger/40 focus-visible:ring-danger/20 dark:hover:bg-danger/25",
        link: "text-primary underline-offset-4 hover:underline",
}

const SIZE: Record<ButtonSize, string> = {
        default:
          "h-8 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        xs: "h-6 gap-1 rounded-[min(var(--radius-md),10px)] px-2 text-xs in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1 rounded-[min(var(--radius-md),12px)] px-2.5 text-[0.8rem] in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-9 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        // `icon` (32px) is the standalone dismiss/action target (dialog + sheet +
        // drawer close, header controls) — it gets a centered transparent hit-slop
        // pseudo that expands the TOUCH target toward 44px (before:size-11) without
        // growing the visual button. Deliberately NOT applied to icon-xs/icon-sm:
        // those are the DENSE admin clusters (API vault, team rows, driver docs)
        // where a 44px slop on 24-28px buttons a few px apart would overlap and
        // steal each other's taps — a per-call `hitSlop`-style opt-in is the right
        // tool there, and those are desktop controls, not primary mobile taps.
        icon: "size-8 relative before:absolute before:left-1/2 before:top-1/2 before:size-11 before:-translate-x-1/2 before:-translate-y-1/2 before:content-['']",
        "icon-xs":
          "size-6 rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-3",
        "icon-sm":
          "size-7 rounded-[min(var(--radius-md),12px)] in-data-[slot=button-group]:rounded-lg",
        "icon-lg": "size-9",
}

function buttonVariants({
  variant = "default",
  size = "default",
  className,
}: {
  variant?: ButtonVariant | null
  size?: ButtonSize | null
  className?: string
} = {}): string {
  return cn(BASE, VARIANT[variant ?? "default"], SIZE[size ?? "default"], className)
}

function Button({
  className,
  variant = "default",
  size = "default",
  isLoading = false,
  disabled,
  children,
  ...props
}: React.ComponentProps<"button"> &
  {
    variant?: ButtonVariant
    size?: ButtonSize
    isLoading?: boolean
  }) {
  const showSpinner = isLoading

  return (
    <button
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }), showSpinner && "relative")}
      disabled={disabled || isLoading}
      aria-busy={isLoading || undefined}
      {...props}
    >
      {showSpinner ? (
        <>
          <span className="opacity-0 inline-flex items-center justify-center gap-1.5">
            {children}
          </span>
          <span className="absolute inset-0 flex items-center justify-center">
            <CircleNotch className="animate-spin" aria-hidden="true" />
          </span>
        </>
      ) : (
        children
      )}
    </button>
  )
}

export { Button, buttonVariants }
