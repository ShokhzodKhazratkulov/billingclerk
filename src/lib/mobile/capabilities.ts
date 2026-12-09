// Relative, not the `@/` alias: this module is imported by the Expo app through
// `@billingclerk/shared`, whose tsconfig maps `@/` to MOBILE source. The role
// vocabulary must stay in a zero-server-import module so native typechecking
// never follows require-role into Next.js, auth, Prisma, or PostgreSQL.
import type { Role } from "../role-types";

export const MOBILE_CAPABILITIES = [
  "loads.view",
  "loads.manage",
  "dispatch.manage",
  "money.view",
  "money.manage",
  "settlements.view.own",
  "expenses.submit",
  "expenses.approve",
  "cod.report",
  "inspections.capture",
  "pti.submit",
  "pti.defects.manage",
  "team.view",
  "team.manage",
  "messages.view",
  "messages.send",
  "location.view",
  "reports.view",
  "location.share",
  "notifications.register",
] as const;

export type MobileCapability = (typeof MOBILE_CAPABILITIES)[number];

const OFFICE_LOAD_MANAGERS: Role[] = ["owner", "admin", "dispatcher"];
const MONEY_ROLES: Role[] = ["owner", "admin", "accountant"];

export function mobileCapabilitiesForRole(role: Role): MobileCapability[] {
  const capabilities: MobileCapability[] = ["loads.view", "notifications.register"];

  if (OFFICE_LOAD_MANAGERS.includes(role)) {
    capabilities.push(
      "loads.manage",
      "dispatch.manage",
      "inspections.capture",
      "team.view",
      "messages.view",
      "messages.send",
      "location.view"
    );
  }
  if (role === "driver") {
    capabilities.push(
      "inspections.capture",
      "messages.view",
      "messages.send",
      "location.share",
      "settlements.view.own",
      // A driver submits their own expense claims but never decides one:
      // `expenses.approve` is an office capability, and the API additionally
      // refuses a decision from the submitting user's own account.
      "expenses.submit",
      // Reporting COD cash collected at delivery. This records EVIDENCE for the
      // office's settlement review; it never edits a settlement line.
      "cod.report",
      // PTI/DVIR: a driver submits their own pre/post-trip checklist for
      // their own truck. No office role submits a PTI on a driver's behalf
      // in this slice (an admin/web surface may read/void later).
      "pti.submit"
    );
  }
  if (MONEY_ROLES.includes(role)) {
    capabilities.push(
      "money.view",
      "money.manage",
      "reports.view",
      "expenses.approve"
    );
  }
  if (role === "readonly") {
    capabilities.push("reports.view");
  }
  if (role === "owner" || role === "admin") {
    capabilities.push("team.manage", "pti.defects.manage");
  }

  return capabilities;
}
