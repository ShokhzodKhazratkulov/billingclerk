import "server-only";
/**
 * THE single writer for InsurancePolicy (SAF-3; enforced by
 * NO_DIRECT_INSURANCE_WRITE in eslint.config.mjs and
 * insurance-single-writer.test.ts). Takes the caller's `tx` + `orgId`,
 * returns `{ ok: true, … } | { ok: false, refusal }`. F10: the ONE place a
 * "YYYY-MM-DD" string becomes a Date. Money arrives as validated integer
 * cents (validation.ts) and is stored untouched — no arithmetic here.
 * A cancelled policy is frozen (history); it is never deleted.
 */
import type { InsurancePolicy, Prisma } from "@prisma/client";
import { parseDateDayStrict } from "@/lib/date-utils";
import type { PolicyCancelInput, PolicyCreateInput, PolicyUpdateInput } from "./validation";

export const INSURANCE_REFUSAL_STATUS = { "not-found": 404, cancelled: 409, "term-invalid": 422 } as const;
export type InsuranceRefusalCode = keyof typeof INSURANCE_REFUSAL_STATUS;
export interface InsuranceRefusal { code: InsuranceRefusalCode; status: number; detail?: Record<string, unknown> }
type Refused = { ok: false; refusal: InsuranceRefusal };
const refuse = (code: InsuranceRefusalCode): Refused => ({ ok: false, refusal: { code, status: INSURANCE_REFUSAL_STATUS[code] } });
export type PolicyResult = { ok: true; policy: InsurancePolicy; before?: Partial<InsurancePolicy> } | Refused;

function dayToDate(value: string): Date {
  const d = parseDateDayStrict(value);
  if (!d) throw new Error(`insurance write: expected a validated YYYY-MM-DD day, got ${JSON.stringify(value)}`);
  return d;
}

export async function createPolicy(tx: Prisma.TransactionClient, orgId: string, actor: { email: string }, input: PolicyCreateInput): Promise<PolicyResult> {
  const { effectiveOn, expiresOn, certificateHolders, ...rest } = input;
  const policy = await tx.insurancePolicy.create({
    data: { ...rest, orgId, effectiveOn: dayToDate(effectiveOn), expiresOn: dayToDate(expiresOn), certificateHolders: certificateHolders as Prisma.InputJsonValue, createdByEmail: actor.email },
  });
  return { ok: true, policy };
}

export async function updatePolicy(tx: Prisma.TransactionClient, orgId: string, id: string, patch: PolicyUpdateInput): Promise<PolicyResult> {
  const current = await tx.insurancePolicy.findFirst({ where: { id, orgId } });
  if (!current) return refuse("not-found");
  if (current.cancelledOn) return refuse("cancelled");
  // The term rule on the MERGED row (a partial patch of one date), so the DB
  // CHECK is a backstop and this is the refusal that returns (C-26).
  const effectiveOn = patch.effectiveOn ? dayToDate(patch.effectiveOn) : current.effectiveOn;
  const expiresOn = patch.expiresOn ? dayToDate(patch.expiresOn) : current.expiresOn;
  if (expiresOn.getTime() <= effectiveOn.getTime()) return refuse("term-invalid");
  const { effectiveOn: _e, expiresOn: _x, certificateHolders, ...rest } = patch;
  void _e; void _x;
  const policy = await tx.insurancePolicy.update({
    where: { id },
    data: {
      ...rest,
      ...(patch.effectiveOn ? { effectiveOn } : {}),
      ...(patch.expiresOn ? { expiresOn } : {}),
      ...(certificateHolders !== undefined ? { certificateHolders: certificateHolders as Prisma.InputJsonValue } : {}),
    },
  });
  const before: Partial<InsurancePolicy> = {};
  for (const k of Object.keys(patch) as (keyof InsurancePolicy)[]) if (k in current) (before as Record<string, unknown>)[k] = current[k];
  return { ok: true, policy, before };
}

export async function cancelPolicy(tx: Prisma.TransactionClient, orgId: string, id: string, input: PolicyCancelInput): Promise<PolicyResult> {
  const current = await tx.insurancePolicy.findFirst({ where: { id, orgId } });
  if (!current) return refuse("not-found");
  if (current.cancelledOn) return refuse("cancelled");
  const cancelledOn = dayToDate(input.cancelledOn);
  if (cancelledOn.getTime() < current.effectiveOn.getTime()) return refuse("term-invalid");
  const policy = await tx.insurancePolicy.update({ where: { id }, data: { cancelledOn, cancellationReason: input.cancellationReason } });
  return { ok: true, policy, before: { cancelledOn: null, expiresOn: current.expiresOn } };
}
