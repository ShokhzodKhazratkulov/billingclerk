/**
 * Client-side mirrors of the load-drawer mutation route roles.
 *
 * These helpers are UX gates only. Every corresponding API route remains the
 * authoritative permission boundary; keeping the mirrors tested prevents a
 * control from looking interactive when the server will always reject it.
 */
export function canAttachLoadDocuments(role: string | null | undefined): boolean {
  return role != null && ["owner", "admin", "dispatcher"].includes(role);
}

export const canManageCustomerUpdates = canAttachLoadDocuments;

export function canManageLoadInspections(role: string | null | undefined): boolean {
  return role != null && ["owner", "admin", "dispatcher", "accountant"].includes(role);
}

export function canVoidLoadInspections(role: string | null | undefined): boolean {
  return role != null && ["owner", "admin", "dispatcher"].includes(role);
}
