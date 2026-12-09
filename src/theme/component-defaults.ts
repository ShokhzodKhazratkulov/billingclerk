/**
 * Haulspan's runtime Ant component defaults.
 *
 * ThemeConfig controls pixels, but Ant's ConfigProvider also owns default
 * component variants. Keep the two contracts separate: a bare Ant Button
 * created by Modal/Notification/another Ant component must look like the same
 * tonal secondary action as KitButton, never Ant's white outlined default.
 *
 * ZERO SERVER IMPORTS (C-8): this is a literal client-safe contract.
 */
export const HAULSPAN_ANT_COMPONENT_DEFAULTS = {
  button: {
    color: "default",
    variant: "filled",
  },
} as const;
