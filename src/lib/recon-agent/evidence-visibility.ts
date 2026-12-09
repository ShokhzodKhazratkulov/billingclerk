import type { Prisma } from "@prisma/client";
import { RECON_NOISE_RESOLUTION_CODES } from "./constants";

/** Resolved non-payment mail is audit history, not an expired review exception.
 * Reopened cards stay visible even when they retain their prior outcome code. */
export const reviewExceptionVisibilityWhere: Prisma.InboxItemWhereInput = {
  OR: [
    { state: { not: "Resolved" } }, // prisma-not-ok: state is NOT NULL
    { outcomeCode: null },
    { outcomeCode: { notIn: [...RECON_NOISE_RESOLUTION_CODES] } }, // prisma-not-ok: NULL is included by the branch above
  ],
};
