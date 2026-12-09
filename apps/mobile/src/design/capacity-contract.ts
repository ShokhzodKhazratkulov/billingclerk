/**
 * What the Kinetic Capacity primitives DECIDE, separated from what they draw.
 *
 * The brief asked for behavioural tests of the strip — "total=9 renders 9
 * slots" — to close a hole it correctly identified: the existing source guard
 * (`kinetic-capacity.test.ts`) is `not.toMatch(/length:\s*9\b/)`, and
 * `Array.from({length: capacity})` walks straight through a regex. But this
 * package has no React renderer (`vitest.config.ts` is `environment: 'node'`
 * and only collects `*.test.ts`), and adding one is its own project.
 *
 * Moving the decision is the better answer anyway. The slot list is derived
 * HERE and the component only maps over it, so the count is asserted for real
 * in node — and the evasion the guard was reaching for becomes impossible,
 * because the component has no other source of slots to hard-code.
 */

/**
 * One slot's meaning. Deliberately four disjoint states, matching
 * `stopAccountability`, which assigns every vehicle to exactly one.
 *
 * `overLimit` is absent on purpose. Vehicle progress satisfies
 * `done + waived <= total` by construction, so no production path reaches it;
 * it is a TRAILER-capacity concept driven by `Trailer.nominalVehicleCapacity`,
 * which this work defers. Drawing a state nothing can produce teaches the next
 * author it is proven (C-29).
 */
export type CapacitySlot = 'confirmed' | 'onDevice' | 'waived' | 'awaiting';

export interface CapacityCounts {
  /** Vehicles the SERVER has confirmed signed for this phase. */
  confirmed: number;
  /** Signed and queued on THIS phone, not yet confirmed by the server. */
  locallyAccounted: number;
  /** Vehicles the office released; the gate no longer waits on them. */
  waived: number;
  total: number;
}

/**
 * The slots to draw, one per vehicle on the manifest.
 *
 * Ordered so the strip fills from the left as work lands, and truncated to
 * `total` so a miscounted input can never draw more slots than there are cars.
 */
export function capacitySlots(counts: CapacityCounts): CapacitySlot[] {
  const total = Math.max(0, Math.trunc(counts.total));
  const filled: CapacitySlot[] = [
    ...Array<CapacitySlot>(clamp(counts.confirmed, total)).fill('confirmed'),
    ...Array<CapacitySlot>(clamp(counts.locallyAccounted, total)).fill('onDevice'),
    ...Array<CapacitySlot>(clamp(counts.waived, total)).fill('waived'),
  ].slice(0, total);
  return [
    ...filled,
    ...Array<CapacitySlot>(total - filled.length).fill('awaiting'),
  ];
}

function clamp(value: number, total: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(Math.max(0, Math.trunc(value)), total);
}

/**
 * Every wording the strip can say, in one place, because these sentences are
 * owner copy and changing them should be a one-line edit rather than a hunt.
 */
export const CAPACITY_COPY = {
  empty: 'No vehicles on this load yet.',
  confirmed: (confirmed: number, total: number) =>
    `${confirmed} of ${total} vehicles confirmed`,
  waived: (waived: number) => `${waived} released by dispatch`,
  onDevice: (onDevice: number, deviceName: string) =>
    `${onDevice} still only on this ${deviceName}`,
} as const;

/**
 * The strip's text, which is MANDATORY beside the visual — colour alone never
 * carries meaning (§4).
 *
 * The headline counts `confirmed` and nothing else. `stopAccountability` states
 * the law this obeys: confirmed and locallyAccounted are different facts and
 * are never summed, because one number covering both would let the app claim a
 * server confirmation it does not have. The device-held cars get their own
 * clause instead, and it says they have not reached the server rather than that
 * they are safe — that difference is what a lost phone costs.
 */
export function capacityLabel(counts: CapacityCounts, deviceName: string): string {
  const slots = capacitySlots(counts);
  if (slots.length === 0) return CAPACITY_COPY.empty;
  const confirmed = slots.filter((slot) => slot === 'confirmed').length;
  const waived = slots.filter((slot) => slot === 'waived').length;
  const onDevice = slots.filter((slot) => slot === 'onDevice').length;
  return [
    CAPACITY_COPY.confirmed(confirmed, slots.length),
    ...(waived > 0 ? [CAPACITY_COPY.waived(waived)] : []),
    ...(onDevice > 0 ? [CAPACITY_COPY.onDevice(onDevice, deviceName)] : []),
  ].join(' · ');
}

export type ExceptionTone = 'clean' | 'info' | 'warning' | 'danger';

export interface ExceptionRowState {
  /** A clean row is one quiet line: no chevron, and `detail` is not rendered. */
  expandable: boolean;
  /** Colour never carries the state alone (§4), so a non-clean row is labelled. */
  statusLabel: string | null;
  expanded: boolean;
}

const TONE_LABEL: Record<ExceptionTone, string | null> = {
  clean: null,
  info: 'Note',
  warning: 'Attention',
  danger: 'Blocked',
};

export function exceptionRowState(input: {
  tone: ExceptionTone;
  detail?: string;
  defaultExpanded?: boolean;
}): ExceptionRowState {
  // Expandability follows the DETAIL, not the tone alone: a warning with
  // nothing behind it offering a chevron is a control that does nothing.
  const expandable = input.tone !== 'clean' && Boolean(input.detail);
  return {
    expandable,
    statusLabel: TONE_LABEL[input.tone],
    expanded: expandable && input.defaultExpanded === true,
  };
}
