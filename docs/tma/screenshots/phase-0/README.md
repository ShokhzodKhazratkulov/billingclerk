# Phase 0 visual QA

Captured at a 390×844 CSS-pixel mobile viewport (2× device scale) from the
actual `/tma` route with Telegram 9.6 and API responses mocked at the browser
boundary. Each image is a full-page capture.

| Screen | Light | Dark |
| --- | --- | --- |
| Loads | `light-loads.webp` | `dark-loads.webp` |
| Load detail | `light-load-detail.webp` | `dark-load-detail.webp` |
| Delivery inspection | `light-inspection.webp` | `dark-inspection.webp` |
| Settlement | `light-settlement.webp` | `dark-settlement.webp` |

The `before/` directory contains the same fixture, viewport, screen set, and
theme pair captured from untouched commit `761e85b` for the PR comparison.

The capture waits beyond the 220ms screen-motion token before each screenshot,
so images represent settled UI rather than an in-progress fade.

Captures are committed as lossless WebP to preserve pixel fidelity without
carrying multi-megabyte PNG history.

The browser/next-themes preference is deliberately held in **light mode for
both passes**. The dark set is driven only by Telegram's `colorScheme` and
`themeParams`, proving embedded shared inspection utilities inherit the TMA
theme instead of the host website theme. The capture fails if any visible TMA
control measures below 44×44 px or if the inspection heading does not resolve
to Telegram's expected ink color.
