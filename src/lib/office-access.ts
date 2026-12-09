/** Client-safe role ceiling for the office TMS. Native driver access is separate. */
export const OFFICE_ROLES = ["owner", "admin", "dispatcher", "accountant", "readonly"] as const;

export function canAccessOffice(role: string | undefined): boolean {
  return role !== undefined && (OFFICE_ROLES as readonly string[]).includes(role);
}
