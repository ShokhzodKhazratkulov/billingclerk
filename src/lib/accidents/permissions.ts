export function canViewAccidents(role: string | null | undefined): boolean {
  return ["owner", "admin", "dispatcher", "accountant", "readonly"].includes(
    role ?? ""
  );
}

export function canWriteAccidents(role: string | null | undefined): boolean {
  return ["owner", "admin", "dispatcher"].includes(role ?? "");
}

export function canAdjudicateAccidents(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

export function canExportAccidents(role: string | null | undefined): boolean {
  return ["owner", "admin", "accountant"].includes(role ?? "");
}

export function canSeedClaims(role: string | null | undefined): boolean {
  return canWriteAccidents(role);
}
