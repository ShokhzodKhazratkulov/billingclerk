import "server-only";

import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";
import {
  CREDIT_LIMIT_MODE_KEY,
  creditVerdict,
  parseCreditLimitMode,
  type CustomerCreditDecision,
  type CustomerCreditFacts,
} from "@/lib/credit-limit";
import { creditExposureCents } from "@/lib/customer";

export async function readCustomerCreditFactsTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  customerId: string,
): Promise<CustomerCreditFacts | null> {
  const customer = await tx.customer.findFirst({
    where: { id: customerId, orgId },
    select: { id: true, creditLimitCents: true },
  });
  if (!customer) return null;
  const modeRow = await tx.orgConfig.findUnique({
    where: { orgId_key: { orgId, key: CREDIT_LIMIT_MODE_KEY } },
    select: { value: true },
  });
  const exposureCents = await creditExposureCents(orgId, customerId, tx);
  if (exposureCents === null) return null;
  return {
    customerId: customer.id,
    limitCents: customer.creditLimitCents,
    exposureCents,
    mode: parseCreditLimitMode(modeRow?.value),
    asOf: new Date().toISOString(),
  };
}

/**
 * Serializes every load-create writer for one customer. The advisory lock is
 * acquired after the caller's Load/Driver locks and remains held through the
 * eventual Load insert/commit, closing the check-then-create race.
 */
export async function evaluateCustomerCreditForLoadTx(
  tx: Prisma.TransactionClient,
  input: { orgId: string; customerId: string; newLoadCents: number },
): Promise<CustomerCreditDecision | null> {
  await takeAdvisoryXactLock(
    tx,
    `customer-credit:${input.orgId}:${input.customerId}`,
  );
  const facts = await readCustomerCreditFactsTx(tx, input.orgId, input.customerId);
  if (!facts) return null;
  return {
    ...facts,
    ...creditVerdict({
      limitCents: facts.limitCents,
      exposureCents: facts.exposureCents,
      newLoadCents: input.newLoadCents,
      mode: facts.mode,
    }),
  };
}
