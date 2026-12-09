import "server-only";
import type { Prisma } from "@prisma/client";
import { allocateSequenceNumber } from "@/lib/sequence-numbering";
import { formatAccidentNumber } from "./vocabulary";

export function accidentSequenceKey(orgId: string, occurredOn: Date): string {
  return `accident_seq:${occurredOn.getUTCFullYear()}:${orgId}`;
}

export async function allocateAccidentNumber(
  tx: Prisma.TransactionClient,
  orgId: string,
  occurredOn: Date
): Promise<string> {
  const sequence = await allocateSequenceNumber(
    tx,
    accidentSequenceKey(orgId, occurredOn)
  );
  return formatAccidentNumber(occurredOn.getUTCFullYear(), sequence);
}
