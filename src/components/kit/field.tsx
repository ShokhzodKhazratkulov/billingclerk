// a11y contract: Field composes a Label + a single form control + optional
// description + optional error into one wired unit. It generates one
// `useId()`-based id and derives `${id}-description` / `${id}-error`, then
// exposes them through React context (FieldContext). FieldControl (a thin
// wrapper you put around Input/Select/Textarea/etc.) reads the context and
// injects `{ id, "aria-describedby": ..., "aria-invalid": ... }` onto its
// single child via a typed cloneElement. NOTE: that injection OVERRIDES the
// child's own aria-invalid with the Field's error state — controls whose
// validity is driven by their own logic (e.g. the #84 margin parse guard)
// must NOT be wrapped in FieldControl; give them a plain label +
// aria-invalid directly. It reaches the child via
// normal typed props. FieldDescription/FieldError read the same context to
// render with the matching ids. aria-describedby includes the description
// id and, when `error` is set, the error id too, so screen readers announce
// both hint and error; aria-invalid is set on the control whenever `error`
// is present so AT and the input/select/textarea's own aria-invalid
// styling activate together.
import * as React from "react"

import { cn } from "@/lib/utils"
import { Label } from "@/components/kit/label"

type FieldContextValue = {
  controlId: string
  descriptionId: string
  errorId: string
  hasDescription: boolean
  hasError: boolean
}

const FieldContext = React.createContext<FieldContextValue | null>(null)

function useFieldContext(component: string): FieldContextValue {
  const ctx = React.useContext(FieldContext)
  if (!ctx) {
    throw new Error(`${component} must be rendered inside a <Field>`)
  }
  return ctx
}

function Field({
  className,
  children,
  description,
  error,
  ...props
}: React.ComponentProps<"div"> & {
  description?: React.ReactNode
  error?: React.ReactNode
}) {
  const reactId = React.useId()
  const controlId = `field-${reactId}`
  const descriptionId = `${controlId}-description`
  const errorId = `${controlId}-error`

  const value = React.useMemo<FieldContextValue>(
    () => ({
      controlId,
      descriptionId,
      errorId,
      hasDescription: description != null,
      hasError: error != null,
    }),
    [controlId, descriptionId, errorId, description, error]
  )

  return (
    <FieldContext.Provider value={value}>
      <div data-slot="field" className={cn("grid gap-1.5", className)} {...props}>
        {children}
        {description != null && (
          <p
            data-slot="field-description"
            id={descriptionId}
            className="text-muted-foreground text-sm"
          >
            {description}
          </p>
        )}
        {error != null && (
          <p
            data-slot="field-error"
            id={errorId}
            role="alert"
            className="text-destructive text-sm"
          >
            {error}
          </p>
        )}
      </div>
    </FieldContext.Provider>
  )
}

function FieldLabel({
  className,
  ...props
}: React.ComponentProps<typeof Label>) {
  const { controlId } = useFieldContext("FieldLabel")
  return <Label htmlFor={controlId} className={className} {...props} />
}

/**
 * Wraps a single form control (Input, Textarea, SelectTrigger, etc.) and
 * injects `id` / `aria-describedby` / `aria-invalid` derived from the
 * enclosing <Field>. `children` must be a single element accepting those
 * three DOM-standard props — true of every native form control and every
 * primitive in this kit.
 */
function FieldControl({
  children,
}: {
  children: React.ReactElement<{
    id?: string
    "aria-describedby"?: string
    "aria-invalid"?: boolean
  }>
}) {
  const { controlId, descriptionId, errorId, hasDescription, hasError } =
    useFieldContext("FieldControl")

  const describedBy =
    [hasDescription ? descriptionId : null, hasError ? errorId : null]
      .filter(Boolean)
      .join(" ") || undefined

  return React.cloneElement(children, {
    id: controlId,
    "aria-describedby": describedBy,
    "aria-invalid": hasError || undefined,
  })
}

export { Field, FieldControl, FieldLabel }
