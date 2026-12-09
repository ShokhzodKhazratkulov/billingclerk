/**
 * Pure row projection for the register table and the drawer header: status
 * badge, `formatUSD(totalFineCents)`, the OOS flag, the subject labels and
 * the date display. HUMAN identifiers only — a driver's name and a unit's
 * number — never a cuid (C-63). The rollup fields are rendered as stored;
 * they are never recomputed here (derive.ts is the one authority, C-17).
 *
 * ZERO-SERVER-IMPORT: ./vocabulary, @/lib/money, @/lib/date-utils only.
 */
import { formatUSD } from "@/lib/money";
import { formatDateUTC } from "@/lib/date-utils";
import {
  ROADSIDE_LEVEL_LABELS, ROADSIDE_STATUS_LABELS, isRoadsideLevel, isRoadsideStatus, type RoadsideStatus,
} from "./vocabulary";

export type RoadsideBadgeVariant = "neutral" | "success" | "info" | "warning" | "error";

/** Every status has a variant — vocabulary.test.ts/view.test.ts pin the cover. */
export const ROADSIDE_STATUS_BADGE: Readonly<Record<RoadsideStatus, RoadsideBadgeVariant>> = {
  Open: "info",
  CorrectionCertified: "success",
  Closed: "neutral",
};

export interface RoadsideNamed { id: string; name: string }
export interface RoadsideUnit { id: string; unitNumber: string }

/** The list row the register renders — the wire shape of GET /api/safety/roadside items. */
export interface RoadsideRowLike {
  reportNumber: string;
  inspectionDate: string | Date;
  inspectionTime: string | null;
  level: number;
  state: string | null;
  city: string | null;
  outOfService: boolean;
  totalFineCents: number;
  status: string;
  archivedAt: string | Date | null;
  driver: RoadsideNamed | null;
  coDriver: RoadsideNamed | null;
  truck: RoadsideUnit | null;
  trailer: RoadsideUnit | null;
}

export function statusBadge(status: string): { variant: RoadsideBadgeVariant; label: string } {
  if (isRoadsideStatus(status)) return { variant: ROADSIDE_STATUS_BADGE[status], label: ROADSIDE_STATUS_LABELS[status] };
  return { variant: "neutral", label: status };
}

export function levelLabel(level: number): string {
  return isRoadsideLevel(level) ? ROADSIDE_LEVEL_LABELS[level] : `Level ${level}`;
}

/** The driver's NAME (and the co-driver's, when present); "—" for a Level 5 row. Never an id. */
export function driverLabel(row: Pick<RoadsideRowLike, "driver" | "coDriver">): string {
  if (!row.driver) return "—";
  return row.coDriver ? `${row.driver.name} / ${row.coDriver.name}` : row.driver.name;
}

/** Unit NUMBERS, truck first; "—" when neither is set. Never an id. */
export function unitLabel(row: Pick<RoadsideRowLike, "truck" | "trailer">): string {
  const parts = [row.truck?.unitNumber, row.trailer?.unitNumber].filter((p): p is string => Boolean(p));
  return parts.length ? parts.join(" + ") : "—";
}

export function locationLabel(row: Pick<RoadsideRowLike, "city" | "state">): string {
  const parts = [row.city, row.state].filter((p): p is string => Boolean(p));
  return parts.length ? parts.join(", ") : "—";
}

export function fineLabel(row: Pick<RoadsideRowLike, "totalFineCents">): string {
  return formatUSD(row.totalFineCents);
}

export function inspectionDateLabel(row: Pick<RoadsideRowLike, "inspectionDate" | "inspectionTime">): string {
  const day = formatDateUTC(row.inspectionDate);
  return row.inspectionTime ? `${day} ${row.inspectionTime}` : day;
}
