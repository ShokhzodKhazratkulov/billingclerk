/**
 * Map a Prisma P2002 unique-constraint error to a human field name, robust to
 * the driver-adapter shape. With the pg adapter (our setup) the violated columns
 * live at meta.driverAdapterError.cause.constraint.fields (quoted) and the
 * constraint name in cause.originalMessage — NOT in meta.target. We scan every
 * known location so the message stays specific regardless of Prisma's shape.
 */

import { isUniqueViolation, errorText } from "@/lib/prisma-errors";

/** The subset of a P2002 error we probe, across driver-adapter variants.
 *  Everything optional — the shape is inspected, never trusted. */
interface P2002Like {
  code?: string;
  meta?: {
    target?: unknown;
    driverAdapterError?: {
      cause?: {
        constraint?: { fields?: unknown } | string;
        originalMessage?: string;
      };
    };
  };
}

export function uniqueViolationField(
  error: unknown
): "document" | "load number" | "invoice number" | "value" | null {
  const e = (error ?? {}) as P2002Like;
  // Shape-robust: accepts mapped P2002 AND the raw-SQLSTATE/unmapped shapes
  // (see prisma-errors.ts — observed live on Neon 2026-07-02).
  if (!isUniqueViolation(error)) return null;
  const cause = e.meta?.driverAdapterError?.cause;
  const constraint = cause?.constraint;
  const constraintFields =
    typeof constraint === "object" && constraint !== null && Array.isArray(constraint.fields)
      ? constraint.fields
      : [];
  const haystack = [
    ...(Array.isArray(e.meta?.target) ? e.meta.target : []),
    ...constraintFields,
    typeof constraint === "string" ? constraint : "",
    cause?.originalMessage ?? "",
    errorText(error),
  ]
    .join(" ")
    .toLowerCase();
  // contentHash is the strongest signal — a same-file re-upload — so check first.
  if (haystack.includes("contenthash")) return "document";
  if (haystack.includes("loadnumber")) return "load number";
  if (haystack.includes("invoicenumber")) return "invoice number";
  return "value";
}
