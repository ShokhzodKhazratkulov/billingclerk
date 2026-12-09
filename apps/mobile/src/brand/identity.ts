/**
 * Public Haulspan identity for the Expo iOS/Android app.
 *
 * Intentionally dependency-free and deliberately equivalent to the web
 * contract in `src/brand/identity.ts`. Metro cannot safely resolve through the
 * monorepo boundary, so these values are duplicated here rather than imported
 * (handoff §8).
 *
 * PUBLIC BRAND COPY ONLY. The stable technical identifiers — Expo slug
 * `billing-clerk`, scheme `billingclerk`, bundle identifier
 * `com.billingclerk.ios`, release API origin, and the
 * `billingclerk-release-runtime-v1` contract — live in `app.json` and are
 * deliberately NOT re-exported here as brand values.
 */
export const MOBILE_PRODUCT_IDENTITY = {
  name: 'Haulspan',
  descriptor: 'Car-haul operations',
  tagline: 'Every vehicle, from pickup to payment.',
  endorsement: 'by Exadot',
  distributor: 'Exadot LLC',
} as const;

/**
 * About/App-information footer. The endorsement is secondary: it appears on
 * sign-in and About, never in a screen header or a transactional status label.
 */
export const MOBILE_ENDORSED_FOOTER =
  `${MOBILE_PRODUCT_IDENTITY.name} · ${MOBILE_PRODUCT_IDENTITY.endorsement}` as const;

/** Legal attribution for About copy. */
export const MOBILE_DISTRIBUTOR_NOTICE =
  `${MOBILE_PRODUCT_IDENTITY.name} is distributed by ${MOBILE_PRODUCT_IDENTITY.distributor}.` as const;
