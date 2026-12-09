import { readableAvailabilityStatus, type AvailabilityStatus } from '@/domain/roles';

export interface TeamRowActiveLoad {
  loadNumber: string | null;
  destination: string;
}

export interface TeamRowInput {
  status: string;
  availabilityStatus: AvailabilityStatus;
  delayedLoadCount: number;
  activeLoad: TeamRowActiveLoad | null;
}

export type TeamRowTone = 'success' | 'info' | 'warning' | 'neutral';

export interface TeamRowStatus {
  label: string;
  tone: TeamRowTone;
}

/**
 * The row's meta line (M-43): "On load BC-10482 · Raleigh" / "Off duty" —
 * one sentence naming what the driver is doing right now, never the raw
 * enum. On a load it names the load and destination city rather than just
 * repeating the trailing status word.
 */
export function teamRowMeta(input: TeamRowInput): string {
  if (input.status === 'Inactive') return 'Inactive';
  if (input.availabilityStatus === 'OnLoad' && input.activeLoad) {
    const city = input.activeLoad.destination.split(',')[0]?.trim();
    const label = input.activeLoad.loadNumber ?? 'a load';
    return city ? `On load ${label} · ${city}` : `On load ${label}`;
  }
  return readableAvailabilityStatus(input.availabilityStatus);
}

/**
 * The trailing StatusIndicator. A delayed load always wins the dot's tone —
 * it is the one thing on this row that needs a look — otherwise the dot
 * just names plain availability. Amber is rationed to the genuine exception,
 * never the ordinary "on a load" state (S3/law).
 */
export function teamRowStatus(input: TeamRowInput): TeamRowStatus {
  if (input.status === 'Inactive') return { label: 'Inactive', tone: 'neutral' };
  if (input.delayedLoadCount > 0) return { label: 'Attention', tone: 'warning' };
  switch (input.availabilityStatus) {
    case 'Available':
      return { label: 'Available', tone: 'success' };
    case 'OnLoad':
      return { label: 'On load', tone: 'info' };
    case 'OffDuty':
      return { label: 'Off duty', tone: 'neutral' };
  }
}
