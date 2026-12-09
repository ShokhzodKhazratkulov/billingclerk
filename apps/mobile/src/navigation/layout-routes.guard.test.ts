import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * C-75 — the signing surface is a ROUTE, and its options are the fix.
 *
 * `pti/[type]/sign` is only better than the pad it replaces because of what the
 * navigator does with it: full-screen (nothing else on the screen), landscape
 * (a signature has room), and no back-swipe (a swipe from the edge is not a pen
 * stroke). Registering the screen without those options, or letting the inline
 * pad come back to the review form, restores the defect while every other test
 * stays green — so this guard is written as the route the defect would take.
 *
 * Comments are stripped first: several assertions below are about code that
 * must be ABSENT, and a comment naming it would satisfy them.
 */
const MOBILE_SRC = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  '..'
);

function code(relative: string): string {
  return readFileSync(path.join(MOBILE_SRC, relative), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
}

const LAYOUT = code('app/_layout.tsx');
const ROUTE = code('app/pti/[type]/sign.tsx');
const ROUTES = code('navigation/routes.ts');
const REVIEW = code('screens/pti-review-screen.tsx');

/** The `<Stack.Screen …>` element registering one route name. */
function registration(name: string): string {
  const anchor = LAYOUT.indexOf(`name="${name}"`);
  expect(anchor, `${name} is registered`).toBeGreaterThan(-1);
  const open = LAYOUT.lastIndexOf('<Stack.Screen', anchor);
  const close = LAYOUT.indexOf('/>', anchor);
  return LAYOUT.slice(open, close);
}

describe('the PTI sign route is registered as a full-screen landscape step', () => {
  const SIGN = registration('pti/[type]/sign');

  it('presents full screen with no header', () => {
    expect(SIGN).toContain("presentation: 'fullScreenModal'");
    expect(SIGN).toContain('headerShown: false');
  });

  it('overrides the root portrait lock', () => {
    // The root `screenOptions` pin every screen to `portrait_up`; this route
    // and the guided camera are the two that override it.
    expect(LAYOUT).toContain("orientation: 'portrait_up'");
    expect(SIGN).toContain("orientation: 'landscape'");
  });

  it('disables the back-swipe, so an edge drag cannot read as a stroke', () => {
    expect(SIGN).toContain('gestureEnabled: false');
  });

  it('has a route file that renders the screen and nothing else', () => {
    expect(ROUTE).toContain('PtiSignScreen');
    expect(ROUTE).toContain("type !== 'PreTrip' && type !== 'PostTrip'");
  });

  it('is reachable through the typed route helper, not a string literal', () => {
    expect(ROUTES).toContain("pathname: '/pti/[type]/sign'");
    expect(REVIEW).toContain('ptiSignRoute(type)');
  });
});

describe('the route the defect would take is closed', () => {
  it('the review form no longer hosts a pad inside its ScrollView', () => {
    // `FieldScreen` IS a ScrollView. An inline `SignatureField` here is exactly
    // the shape the owner could not sign on.
    expect(REVIEW).toContain('FieldScreen');
    expect(REVIEW).not.toContain('<SignatureField');
  });

  it('the guided camera keeps its own landscape registration', () => {
    // Pinned so a future sweep that "tidies" the per-route orientation table
    // cannot take the sign route's override with it.
    const camera = registration('inspection/[id]/camera');
    expect(camera).toContain("orientation: 'landscape'");
    expect(camera).toContain("presentation: 'fullScreenModal'");
  });
});
