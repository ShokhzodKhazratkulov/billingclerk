/** The human reference stays available on split loads without a load number. */
export function loadDisplayReference(load: {
  loadNumber?: string | null;
  order?: { externalOrderId?: string | null } | null;
}): string {
  return load.loadNumber || load.order?.externalOrderId || "Not numbered";
}
