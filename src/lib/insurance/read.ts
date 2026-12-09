import "server-only";
/**
 * Readers for the insurance register (SAF-3). Called inside the route's
 * withOrg transaction; the explicit `orgId` predicate is the defense-in-depth
 * (RLS is the floor). Every row leaves with its DERIVED status, computed
 * with the org's resolved lead days for the InsuranceCertificate triple —
 * the ONE threshold authority (C-31) — so the register, the KPI strip and
 * the compliance Expiring tab can never disagree.
 */
import type { InsurancePolicy, Prisma } from "@prisma/client";
import { z } from "zod";
import { readComplianceSettingsTx } from "@/lib/compliance/settings";
import { resolveLeadDays } from "@/lib/compliance/settings-contract";
import { derivePolicyStatus, policyNeedsAttention, type PolicyStatus } from "./derive";
import { certificateHolderSchema, type CertificateHolder, type PolicyListQuery } from "./validation";
import { INSURANCE_LEAD_DAYS_TRIPLE } from "./vocabulary";

export type PolicyWire = Omit<InsurancePolicy, "certificateHolders"> & { certificateHolders: CertificateHolder[]; status: PolicyStatus };
export interface InsuranceCounts { active: number; expiringSoon: number; expired: number; cancelled: number; future: number; annualPremiumCents: number }
export interface PolicyListResult { items: PolicyWire[]; counts: InsuranceCounts; leadDays: number }

const holders = z.array(certificateHolderSchema);

export async function insuranceLeadDays(tx: Prisma.TransactionClient, orgId: string): Promise<number> {
  const settings = await readComplianceSettingsTx(tx, orgId);
  return resolveLeadDays(settings, INSURANCE_LEAD_DAYS_TRIPLE.subjectType, INSURANCE_LEAD_DAYS_TRIPLE.category);
}

export function toWire(row: InsurancePolicy, leadDays: number, now: Date): PolicyWire {
  const parsed = holders.safeParse(row.certificateHolders);
  if (!parsed.success) throw new Error(`insurance read: policy ${row.id} carries malformed certificateHolders`);
  return { ...row, certificateHolders: parsed.data, status: derivePolicyStatus(row, leadDays, now) };
}

function countsOf(items: PolicyWire[]): InsuranceCounts {
  const c: InsuranceCounts = { active: 0, expiringSoon: 0, expired: 0, cancelled: 0, future: 0, annualPremiumCents: 0 };
  for (const p of items) {
    if (p.status.state === "active") c.active += 1;
    else if (p.status.state === "expiring-soon") c.expiringSoon += 1;
    else if (p.status.state === "expired") c.expired += 1;
    else if (p.status.state === "cancelled") c.cancelled += 1;
    else c.future += 1;
    if ((p.status.state === "active" || p.status.state === "expiring-soon") && p.premiumCents !== null) c.annualPremiumCents += p.premiumCents;
  }
  if (!Number.isSafeInteger(c.annualPremiumCents)) throw new Error("insurance read: premium sum exceeds safe integer cents");
  return c;
}

/** Counts are over EVERY policy in the org (the strip), items honour the filter. */
export async function listPolicies(tx: Prisma.TransactionClient, orgId: string, query: PolicyListQuery, now: Date = new Date()): Promise<PolicyListResult> {
  const [rows, leadDays] = await Promise.all([
    tx.insurancePolicy.findMany({ where: { orgId }, orderBy: [{ expiresOn: "asc" }, { id: "asc" }] }),
    insuranceLeadDays(tx, orgId),
  ]);
  const all = rows.map((r) => toWire(r, leadDays, now));
  const items = all.filter((p) => (query.coverageKind ? p.coverageKind === query.coverageKind : true))
    .filter((p) => (query.includeEnded ? true : p.status.state !== "cancelled" && p.status.state !== "expired"));
  return { items, counts: countsOf(all), leadDays };
}

export async function readPolicy(tx: Prisma.TransactionClient, orgId: string, id: string, now: Date = new Date()): Promise<PolicyWire | null> {
  const row = await tx.insurancePolicy.findFirst({ where: { id, orgId } });
  if (!row) return null;
  return toWire(row, await insuranceLeadDays(tx, orgId), now);
}

/** Policies that are expired or expiring soon — the compliance Expiring tab's
 *  Insurance section and (task NR) the notification dispatcher's source. */
export async function insuranceAttention(tx: Prisma.TransactionClient, orgId: string, now: Date = new Date()): Promise<{ items: PolicyWire[]; leadDays: number }> {
  const leadDays = await insuranceLeadDays(tx, orgId);
  const rows = await tx.insurancePolicy.findMany({ where: { orgId, cancelledOn: null }, orderBy: [{ expiresOn: "asc" }, { id: "asc" }] });
  return { items: rows.map((r) => toWire(r, leadDays, now)).filter((p) => policyNeedsAttention(p.status)), leadDays };
}
