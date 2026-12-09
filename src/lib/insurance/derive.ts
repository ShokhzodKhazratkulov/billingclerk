/**
 * Pure policy-state derivation (SAF-3). ZERO-SERVER-IMPORT: the register
 * table, the KPI strip and the compliance Expiring tab all render from it.
 * Nothing here is stored (C-31).
 */
import { daysUntilDue, parseDateDayStrict } from "@/lib/date-utils";

export type PolicyState = "cancelled" | "expired" | "expiring-soon" | "active" | "future";
export interface PolicyStatus { state: PolicyState; daysLeft: number | null }
export interface PolicyDatesLike { effectiveOn: string | Date; expiresOn: string | Date; cancelledOn: string | Date | null }

const day = (v: string | Date): Date | null => (v instanceof Date ? v : parseDateDayStrict(v.slice(0, 10)));

/** `leadDays` is the RESOLVED compliance lead-days threshold for the
 *  InsuranceCertificate triple (settings-contract.ts), never a local constant. */
export function derivePolicyStatus(p: PolicyDatesLike, leadDays: number, now: Date = new Date()): PolicyStatus {
  if (p.cancelledOn !== null) return { state: "cancelled", daysLeft: null };
  const daysLeft = daysUntilDue(p.expiresOn, now);
  const effective = day(p.effectiveOn);
  const untilEffective = effective ? daysUntilDue(effective, now) : null;
  if (untilEffective !== null && untilEffective > 0) return { state: "future", daysLeft };
  if (daysLeft === null) return { state: "active", daysLeft: null };
  if (daysLeft < 0) return { state: "expired", daysLeft };
  if (daysLeft <= leadDays) return { state: "expiring-soon", daysLeft };
  return { state: "active", daysLeft };
}

export function policyNeedsAttention(s: PolicyStatus): boolean {
  return s.state === "expired" || s.state === "expiring-soon";
}

export const POLICY_STATE_LABELS: Readonly<Record<PolicyState, string>> = {
  cancelled: "Cancelled",
  expired: "Expired",
  "expiring-soon": "Expiring soon",
  active: "Active",
  future: "Not yet effective",
};

export function expiryPhrase(s: PolicyStatus): string {
  if (s.state === "cancelled") return "Cancelled";
  if (s.state === "future") return "Starts later";
  if (s.daysLeft === null) return "—";
  if (s.daysLeft < 0) return `Expired ${-s.daysLeft} day${s.daysLeft === -1 ? "" : "s"} ago`;
  if (s.daysLeft === 0) return "Expires today";
  return `${s.daysLeft} day${s.daysLeft === 1 ? "" : "s"} left`;
}
