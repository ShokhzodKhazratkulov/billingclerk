/**
 * a11y contract: plain semantic markup, no interactive state of its own. The
 * title renders as an <h1> so each page has exactly one — screen-reader users
 * can jump straight to it. `actions` is rendered as-is (e.g. Buttons already
 * carry their own accessible names).
 *
 * Typography and spacing are shared shell geometry, not page-local taste.
 * Compact headings keep the operational workspace close to its controls.
 */
import * as React from "react"

import { cn } from "@/lib/utils"

function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: React.ReactNode
  description?: React.ReactNode
  actions?: React.ReactNode
  className?: string
}) {
  return (
    <div
      data-slot="page-header"
      className={cn(
        "mb-4 flex flex-wrap items-start justify-between gap-3",
        className
      )}
    >
      <div className="min-w-0 flex-1">
        <h1 className="[font-family:var(--font-haulspan-display)] text-[1.412rem] leading-[1.882rem] font-semibold tracking-tight text-foreground">
          {title}
        </h1>
        {description && (
          <p className="mt-1 max-w-3xl text-sm leading-5 text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      {actions && (
        <div data-slot="page-header-actions" className="flex shrink-0 flex-wrap items-center gap-3">
          {actions}
        </div>
      )}
    </div>
  )
}

export { PageHeader }
