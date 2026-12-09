import type { Accident, Prisma } from "@prisma/client";
import { refuse, type AccidentResult } from "./refusal";

type Tx = Prisma.TransactionClient;

export async function findByCreateRequestId(
  tx: Tx,
  orgId: string,
  requestId: string
): Promise<Accident | null> {
  return tx.accident.findFirst({
    where: { orgId, createRequestId: requestId },
  });
}

export function replayCreate(
  accident: Accident,
  requestId: string,
  fingerprint: string
): AccidentResult<{ accident: Accident; replayed: true }> {
  if (accident.createFingerprint !== fingerprint) {
    return refuse("idempotency-conflict", { requestId });
  }
  return { ok: true, accident, replayed: true };
}
