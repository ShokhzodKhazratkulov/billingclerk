/**
 * The two colours a captured signature is drawn with.
 *
 * A signature PNG is a DOCUMENT, not UI: it is durable-copied into the draft,
 * posted as `image/png`, and rendered later into a BOL/PDF by something that
 * knows nothing about the phone's colour scheme. Painting it from the palette
 * would produce a near-black page with pale ink in dark mode — legally the
 * same signature, practically an unreadable one. So the pad paints white paper
 * and carbon ink in both schemes.
 *
 * These live at the `design/` root rather than in `design/inspection`, because
 * the colour guard (`foundation.test.ts`) rightly refuses hex literals inside
 * the design COMPONENTS — the exception belongs where the raw values live, with
 * the reason attached, not sprinkled at the call site.
 */
export const SIGNATURE_PAPER = '#FFFFFF';
export const SIGNATURE_INK = '#0B0D0C';
