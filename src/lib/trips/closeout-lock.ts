import "server-only";

import type { Prisma } from "@prisma/client";
import { takeAdvisoryXactLock } from "@/lib/advisory-lock";

/**
 * Serializes closeout against new operational exceptions for every child load.
 * This is intentionally independent of the Load row lock: exception creation
 * may be evidence-only, while closeout must still prove that no new safety
 * blocker committed between its read and the Trip Completed claim.
 */
export async function takeTripLoadCloseoutLocks(
  tx: Prisma.TransactionClient,
  orgId: string,
  loadIds: readonly string[]
): Promise<void> {
  for (const loadId of [...new Set(loadIds)].sort()) {
    await takeAdvisoryXactLock(tx, `${orgId}:trip-closeout-load:${loadId}`);
  }
}
