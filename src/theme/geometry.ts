/**
 * Haulspan desktop geometry contract.
 *
 * ZERO SERVER IMPORTS (C-8): this module is consumed by client-side kit
 * adapters and the Ant theme bridge. Keep it dependency-free.
 *
 * Every interactive dimension sits on the 4px operating grid. Compact is the
 * minimum desktop control; standard is the default field/action size; large
 * is reserved for primary actions and high-attention entry points.
 */
export const HAULSPAN_GEOMETRY = {
  control: {
    compact: 32,
    standard: 40,
    large: 44,
  },
  icon: {
    compact: 16,
    standard: 20,
    prominent: 24,
    display: 40,
  },
  spacing: {
    iconText: 12,
  },
  radius: {
    control: 8,
    panel: 12,
  },
  table: {
    headerMinHeight: 40,
    rowMinHeight: 48,
    compactRowMinHeight: 40,
  },
  shell: {
    sidebarExpanded: 232,
    sidebarCollapsed: 76,
    topbarMinHeight: 56,
    navigationItem: 40,
  },
} as const;

export type HaulspanControlSize = keyof typeof HAULSPAN_GEOMETRY.control;
export type HaulspanIconSize = keyof typeof HAULSPAN_GEOMETRY.icon;
