import { z } from "zod";
import { parseDateDayStrict, toDayStringUTC } from "@/lib/date-utils";

export const FACTOR_WRITE_ROLES = ["admin"] as const;
export const FACTOR_ASSIGN_ROLES = ["admin", "accountant"] as const;
export const FACTOR_STAMP_TYPES = ["image/png", "image/jpeg"] as const;
export const FACTOR_STAMP_MAX_BYTES = 2 * 1024 * 1024;

const id = z.string().trim().min(1).max(128);
const optionalText = (max: number) => z.string().trim().min(1).max(max).nullable().optional();
const percent = z.number().finite().min(0).max(100).nullable().optional();
const contractDay = z
  .string()
  .refine((value) => parseDateDayStrict(value) !== null, {
    message: "Use a real YYYY-MM-DD date",
  })
  .nullable()
  .optional();

export const factorCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    contactEmail: z.string().trim().email().max(320).nullable().optional(),
    contactPhone: optionalText(80),
    remitToAddress: optionalText(2000),
    advanceRatePercent: percent,
    feePercent: percent,
    recourse: z.boolean().optional(),
    contractExpiresOn: contractDay,
  })
  .strict();

export const factorUpdateSchema = factorCreateSchema
  .partial()
  .extend({ id, archived: z.boolean().optional() })
  .strict()
  .refine(
    (value) => Object.keys(value).some((key) => key !== "id"),
    "At least one factor field is required",
  );

export const factorAssignSchema = z
  .object({ financialsId: id, factorId: id })
  .strict();

export const factorReleaseSchema = z
  .object({ financialsId: id })
  .strict();

export type FactorCreateInput = z.infer<typeof factorCreateSchema>;
export type FactorUpdateInput = z.infer<typeof factorUpdateSchema>;
export type FactorAssignInput = z.infer<typeof factorAssignSchema>;

export interface FactorWire {
  id: string;
  name: string;
  contactEmail: string | null;
  contactPhone: string | null;
  remitToAddress: string | null;
  advanceRatePercent: number | null;
  feePercent: number | null;
  recourse: boolean;
  contractExpiresOn: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  hasNoaStamp: boolean;
  assignedInvoiceCount: number;
}

export interface FactorWireRow {
  id: string;
  name: string;
  contactEmail: string | null;
  contactPhone: string | null;
  remitToAddress: string | null;
  advanceRatePercent: number | null;
  feePercent: number | null;
  recourse: boolean;
  contractExpiresAt: Date | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  noaStampFileKey: string | null;
  _count?: { assigned: number };
}

export function factorWire(row: FactorWireRow): FactorWire {
  return {
    id: row.id,
    name: row.name,
    contactEmail: row.contactEmail,
    contactPhone: row.contactPhone,
    remitToAddress: row.remitToAddress,
    advanceRatePercent: row.advanceRatePercent,
    feePercent: row.feePercent,
    recourse: row.recourse,
    contractExpiresOn: row.contractExpiresAt
      ? toDayStringUTC(row.contractExpiresAt)
      : null,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    hasNoaStamp: Boolean(row.noaStampFileKey),
    assignedInvoiceCount: row._count?.assigned ?? 0,
  };
}
