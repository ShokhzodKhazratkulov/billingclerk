import "server-only";
/**
 * THE single writer for IftaMileageEntry (Wave D; NO_DIRECT_IFTA_WRITE in
 * eslint.config.mjs + ifta-single-writer.test.ts). An upsert keyed on
 * (truck, quarter, jurisdiction): the office types the quarter's number once
 * and corrects it in place; nothing is derived.
 */
import type { IftaMileageEntry, Prisma } from "@prisma/client";
import type { IftaEntryUpsertInput } from "./validation";

export type IftaWriteResult = { ok: true; entry: IftaMileageEntry; before: number | null } | { ok: false; refusal: { code: "truck-not-found" | "not-found"; status: 404 } };

export async function upsertIftaEntry(tx: Prisma.TransactionClient, orgId: string, actor: { email: string }, input: IftaEntryUpsertInput): Promise<IftaWriteResult> {
  if (!(await tx.truck.findFirst({ where: { id: input.truckId, orgId }, select: { id: true } }))) return { ok: false, refusal: { code: "truck-not-found", status: 404 } };
  const current = await tx.iftaMileageEntry.findFirst({ where: { orgId, truckId: input.truckId, quarter: input.quarter, jurisdiction: input.jurisdiction } });
  if (current) {
    const entry = await tx.iftaMileageEntry.update({ where: { id: current.id }, data: { totalMiles: input.totalMiles, source: input.source } });
    return { ok: true, entry, before: current.totalMiles };
  }
  const entry = await tx.iftaMileageEntry.create({ data: { orgId, truckId: input.truckId, quarter: input.quarter, jurisdiction: input.jurisdiction, totalMiles: input.totalMiles, source: input.source, createdByEmail: actor.email } });
  return { ok: true, entry, before: null };
}

export async function deleteIftaEntry(tx: Prisma.TransactionClient, orgId: string, id: string): Promise<IftaWriteResult> {
  const current = await tx.iftaMileageEntry.findFirst({ where: { id, orgId } });
  if (!current) return { ok: false, refusal: { code: "not-found", status: 404 } };
  await tx.iftaMileageEntry.delete({ where: { id } });
  return { ok: true, entry: current, before: current.totalMiles };
}
