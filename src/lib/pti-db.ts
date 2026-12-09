import "server-only";
import type { Prisma } from "@prisma/client";

/** Every PTI server module runs inside withOrg's interactive transaction —
 *  never a bare prisma client (RLS needs the GUC set on the SAME connection,
 *  with-org.ts). One shared alias so pti.ts / pti-photo.ts / pti-queries.ts /
 *  pti-seed.ts agree on the type. */
export type Db = Prisma.TransactionClient;
