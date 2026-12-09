import "server-only";

import type { Prisma } from "@prisma/client";

import { formatTripNumber } from "./identifier";

/** Allocate the next tenant-scoped Trip number. Gaps are intentional. */
export async function allocateTripNumber(
  tx: Prisma.TransactionClient,
  orgId: string
): Promise<string> {
  const counterKey = `trip_seq:${orgId}`;
  const sequenceRows = await tx.$queryRaw<Array<{ value: string }>>`
    INSERT INTO "AppConfig" ("id", "key", "value", "isSecret", "updatedAt")
    VALUES (gen_random_uuid()::text, ${counterKey}, '1', false, now())
    ON CONFLICT ("key") DO UPDATE
      SET "value" = ((COALESCE(NULLIF("AppConfig"."value", ''), '0'))::int + 1)::text,
          "updatedAt" = now()
    RETURNING "value"`;
  const sequence = Number(sequenceRows[0]?.value);
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new Error("Trip counter returned an invalid sequence");
  }
  return formatTripNumber(sequence);
}
