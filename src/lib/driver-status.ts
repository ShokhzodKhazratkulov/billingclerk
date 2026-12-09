/**
 * Driver active/inactive predicate — the single place the "is this driver
 * assignable to NEW work?" rule lives so the assignment pickers don't
 * copy-paste it.
 *
 * A driver is Active unless explicitly "Inactive". null/undefined status is
 * treated as Active: legacy rows predate the status field (it was added later),
 * so a missing value must NOT retire an existing driver.
 */
export function isActiveDriver(d: { status?: string | null }): boolean {
  return d.status !== "Inactive";
}
