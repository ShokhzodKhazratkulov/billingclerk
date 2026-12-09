# Signal Lane — BillingClerk Driver identity

## Decision

Three directions were considered before screen work:

1. **Roadflare** — warm limestone and cab graphite with electric safety orange;
   memorable diagonal flare. It is highly visible outdoors, but orange competes
   with delay and caution semantics.
2. **Signal Lane** — cool road-slate surfaces, near-black ink, and one electric
   Dispatch Blue; a narrow route beam marks the current step. It stays legible
   in sun, feels calm in a dark cab, and keeps green/red unambiguous.
3. **Night Gauge** — black instrument-panel surfaces with electric violet and
   circular gauges. It is distinctive at night but reads like telemetry rather
   than a fast operational checklist in daylight.

**Signal Lane is the chosen direction.** A driver should see the next action
before reading the screen. The memorable device is the route beam: a short
Dispatch Blue rail/notch attached only to the current stop, current inspection
step, or primary action. Tonal surface steps create depth; card outlines do not.

## Color contract

- `signal.action` / `--tma-color-signal-action` is the **only primary-action
  fill**. Dispatch Blue means “tap this next.” It is not decorative.
- Green is reserved for money-in, verified, and delivered.
- Red is reserved for recorded damage, destructive actions, and exceptions.
- Warning amber communicates delay/caution and never competes with the primary
  action.
- Light and dark themes are separately authored on their own base surfaces.
  Dark is not an inversion of light.
- Telegram `themeParams` may tune canvas, surface, ink, and muted ink through
  runtime adapter inputs. Host surface colors are accepted only when normal
  and muted ink remain at least 4.5:1 on both the supplied surfaces and every
  authored tonal surface they can be mixed with. Product signals and the
  dedicated input outline must remain at least 3:1 on every supplied surface;
  an unsafe set falls back coherently to the authored theme. Signal and
  semantic meanings remain product-owned.

The canonical values are in `src/lib/tma/core/tokens.ts`. The web stylesheet
`src/app/tma/tokens.css` is generated output:

```sh
npm run generate:tma-tokens
```

Vitest fails if that output drifts from the TypeScript source or if critical
light/dark contrast pairs fall below WCAG AA (4.5:1).

## Type, number, and motion contract

- Use the platform system stack only. No webfonts in the Telegram surface.
- Use the documented seven-step type scale; do not improvise near-duplicate
  sizes.
- Structural spacing, radii, and the content width consume the generated
  `--tma-space-*`, `--tma-radius-*`, and `--tma-content-max` variables rather
  than creating a second CSS source of truth.
- Money, VINs, odometers, statement numbers, and counts use tabular numerals
  (`tma-money`, `tma-vin`, `tma-tabular`, or `data-tma-numeric="true"`).
- Interaction motion is 140ms; screen/content motion is 220ms; both use
  `cubic-bezier(0.22, 1, 0.36, 1)`.
- Reduced-motion mode collapses both durations to 1ms and stops decorative
  spinner/pulse animations.

## Component rules

- Minimum interactive target: 44×44 px.
- Components receive render-ready props and emit callbacks. API shaping,
  platform capabilities, and business decisions do not live in markup.
- Use tonal surface steps for hierarchy. A border is a separator or focus aid,
  never the main source of depth.
- Every interactive state needs default, pressed, focus-visible, disabled,
  loading, error, and reduced-motion behavior where applicable.
- Pointer signatures always provide a keyboard, voice-input, and switch-access
  typed-signature alternative that produces the same submitted PNG contract.
- Portals rendered outside `.tma-root` (including toasts) inherit the active
  Telegram scheme and resolved surface tokens, including rich success,
  warning, and error roles, then clean them up on unmount. Informational
  portals stay neutral so Dispatch Blue remains rationed.
- Sticky chrome preserves the combined Telegram safe-area and content-safe-area
  offsets while scrolling, not only at initial layout.
- Focus on a fixed white export surface uses fixed dark ink. Focus over
  arbitrary media uses a contained dual light/dark indicator.
- Primary action count is one. Telegram MainButton owns it when supported; the
  web/native fallback renders the same action, never a duplicate.

## Accessibility checks

- Critical token pairs are measured in both themes by
  `src/lib/tma/core/tokens.test.ts`.
- Focus is always visible, icon-only actions have accessible names, and visual
  order matches focus order.
- Text below 18pt/24px bold must meet 4.5:1 contrast; meaningful non-text UI
  meets 3:1.
