import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Guards for `load-route-map.tsx` (Phase 2 fix round, F3) that a behavioural
 * render test can't reach without a native MapLibre host: the SDK's built-in
 * attribution BUTTON — a 67pt off-brand `#0091FF` control that also scales
 * with Dynamic Type — must be disabled, and the OSM tile licence's required
 * credit must be satisfied by a static caption that renders every time the
 * card does, not only on the happy path.
 *
 * Source is comment-stripped first: the block comment above `OSM_CREDIT`
 * explains all of this in prose and would trivially satisfy a naive
 * string-contains check on the raw file.
 */
const HERE = path.dirname(new URL(import.meta.url).pathname);
const SOURCE = readFileSync(path.join(HERE, 'load-route-map.tsx'), 'utf8');
const CODE = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

// The `<Camera` JSX tag (the first child inside `<MapLibreMap ...>`) is what
// bounds the MapLibreMap opening tag below — NOT a naive `CODE.indexOf('<Camera')`,
// which also matches the `useRef<CameraRef>(null)` generic earlier in the
// file. The trailing newline disambiguates the JSX tag from that generic.
const mapViewOpenTag = CODE.slice(
  CODE.indexOf('<MapLibreMap'),
  CODE.indexOf('<Camera\n')
);

describe('the built-in attribution button', () => {
  it('is disabled on the MapLibreMap instance', () => {
    expect(mapViewOpenTag).toMatch(/attribution=\{false\}/);
  });
});

describe('the built-in wordmark logo (panel round-2, P4)', () => {
  it('is disabled on the MapLibreMap instance', () => {
    expect(mapViewOpenTag).toMatch(/logo=\{false\}/);
  });
});

describe('the required OpenStreetMap credit', () => {
  it('renders the licence-required credit string', () => {
    expect(CODE).toContain('© OpenStreetMap contributors');
  });

  it('renders whenever the card renders MapView — never gated behind the '
    + 'style-load success/failure branch', () => {
    // The map itself lives inside `{!styleFailed ? ( <MapLibreMap ...>
    // ... </MapLibreMap> ) : null}`. The credit caption must sit AFTER that
    // whole ternary closes (`) : null}`), as a sibling of the card, not
    // nested inside the branch that only renders on a successful style load.
    const ternaryStart = CODE.indexOf('{!styleFailed ? (');
    const ternaryEnd = CODE.indexOf(') : null}', ternaryStart) + ') : null}'.length;
    const creditIndex = CODE.indexOf('OSM_CREDIT');
    // First occurrence of `OSM_CREDIT` is its `const` declaration (above the
    // component); the one that matters is the JSX reference, which is the
    // SECOND occurrence.
    const creditJsxIndex = CODE.indexOf('OSM_CREDIT', creditIndex + 1);

    expect(ternaryStart).toBeGreaterThan(-1);
    expect(creditJsxIndex).toBeGreaterThan(ternaryEnd);
  });
});
