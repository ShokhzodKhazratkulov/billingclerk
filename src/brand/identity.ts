/**
 * Public Haulspan identity for the web TMS.
 *
 * ZERO SERVER IMPORTS (C-8): browser components, server metadata, email copy,
 * and integration messages all consume this module. Keep it dependency-free;
 * stable legacy runtime identifiers live at their existing boundaries
 * and are deliberately not re-exported as public brand copy.
 */
export const HAULSPAN_IDENTITY = {
  masterBrand: "Haulspan",
  webProductName: "Haulspan Command",
  descriptor: "Car-haul operations",
  tagline: "Every vehicle, from pickup to payment.",
  endorsement: "by Exadot",
  distributor: "Exadot LLC",
} as const;

export function productPageTitle(section: string): string {
  return `${section} · ${HAULSPAN_IDENTITY.webProductName}`;
}
