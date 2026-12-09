import "server-only";

import type { Prisma } from "@prisma/client";

export const CHECKIN_THROTTLE_MS = 5 * 60 * 1000;

export interface CreateCheckinInput {
  orgId: string;
  loadId: string;
  requiredDriverId?: string | null;
  source: "gps" | "phone";
  lat: number | null;
  lng: number | null;
  accuracy: number | null;
  note: string | null;
  now?: Date;
}

export type CreateCheckinResult =
  | { kind: "ok"; driverId: string }
  | { kind: "not_found" | "no_driver" | "throttled" };

/** Shared GPS/phone authority so both transports use one ownership + throttle rule. */
export async function createLoadCheckin(
  tx: Prisma.TransactionClient,
  input: CreateCheckinInput
): Promise<CreateCheckinResult> {
  // Serialize every transport on the Load row. Without this lock, simultaneous
  // GPS + phone transactions can both observe no recent check-in under READ
  // COMMITTED and both insert, bypassing the shared five-minute throttle.
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Load"
    WHERE id = ${input.loadId} AND "orgId" = ${input.orgId}
    FOR UPDATE
  `;
  if (locked.length === 0) return { kind: "not_found" };

  const load = await tx.load.findFirst({
    where: {
      id: input.loadId,
      orgId: input.orgId,
      ...(input.requiredDriverId ? { driverId: input.requiredDriverId } : {}),
    },
    select: { id: true, driverId: true },
  });
  if (!load) return { kind: "not_found" };
  const driverId = input.requiredDriverId ?? load.driverId;
  if (!driverId) return { kind: "no_driver" };

  const now = input.now ?? new Date();
  const recent = await tx.loadCheckin.findFirst({
    where: {
      orgId: input.orgId,
      loadId: input.loadId,
      createdAt: { gte: new Date(now.getTime() - CHECKIN_THROTTLE_MS) },
    },
    select: { id: true },
  });
  if (recent) return { kind: "throttled" };

  await tx.loadCheckin.create({
    data: {
      orgId: input.orgId,
      loadId: input.loadId,
      driverId,
      source: input.source,
      lat: input.lat,
      lng: input.lng,
      accuracy: input.accuracy,
      note: input.note,
    },
  });
  return { kind: "ok", driverId };
}
