import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const today = readFileSync(path.join(HERE, 'today-screen.tsx'), 'utf8');
const overview = readFileSync(path.join(HERE, 'trip-overview-screen.tsx'), 'utf8');
const stop = readFileSync(path.join(HERE, 'trip-stop-screen.tsx'), 'utf8');
const taskSection = readFileSync(
  path.join(HERE, 'trip-stop-task-section.tsx'),
  'utf8'
);
const hook = readFileSync(
  path.join(HERE, '..', 'providers', 'use-driver-trip-work.ts'),
  'utf8'
);
const tripQueue = readFileSync(
  path.join(HERE, '..', 'providers', 'use-trip-queue.ts'),
  'utf8'
);
const routeMap = readFileSync(
  path.join(HERE, '..', 'maps', 'trip-route-map.tsx'),
  'utf8'
);
const routeGeometryHook = readFileSync(
  path.join(HERE, '..', 'providers', 'use-trip-route-geometry.ts'),
  'utf8'
);
const rootLayout = readFileSync(path.join(HERE, '..', 'app', '_layout.tsx'), 'utf8');

/** A source guard that can be satisfied by the comment explaining it protects
 *  nothing, so every assertion below reads code only. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
}

describe('native Trip workspace source boundaries', () => {
  it('loads a durable /work snapshot before the Trip UI can claim No active loads', () => {
    expect(hook).toContain("'/api/mobile/v1/work'");
    expect(hook).toContain('cachedApiRequest');
    expect(today.indexOf('hasTrips ?')).toBeLessThan(today.indexOf('No active loads'));
  });

  /**
   * REPLACES the assertion that USED to live here (D-2026-0908-33). It read
   *   expect(today.indexOf('unresolvedDirectWork[0]'))
   *     .toBeLessThan(today.indexOf('No active loads'))
   * — i.e. it required the defect to exist. Today rendered the disagreement
   * between two membership predicates as an "Assigned work found" card and a
   * set of Route-queue rows whose only action was a refresh that recomputed the
   * same disagreement, and this guard pinned that card in place. A green test
   * asserting a defect is worse than no test: the fix has to delete it, and
   * whoever restores the test restores the bug.
   */
  it('derives the queue from ONE list and draws no un-actionable snapshot rows', () => {
    const source = withoutComments(today);
    for (const gone of [
      'SnapshotWorkInstrument',
      'SnapshotDirectWorkRow',
      'unresolvedDirectWork',
      'Assigned work found',
      'activeLoadsInRouteOrder',
    ]) {
      expect(source).not.toContain(gone);
    }
    // The membership decision is imported, not re-derived: no second predicate
    // over `directWorkLoads`, and no workflow/status vocabulary in the screen.
    expect(source).toContain('driverQueue({ directWorkLoads, loads, isDemo })');
    expect(source).not.toMatch(/directWorkLoads\s*\.\s*filter/);
    expect(source).not.toMatch(/'(?:Completed|Cancelled|Delivered|InTransit|DeliveryArrived|DeliveryInspected)'/);
    // And nothing offers a refresh as if it could resolve a stuck row.
    expect(source).not.toMatch(/void refresh\(\)/);
  });

  it('shows every conflicting Trip and keeps direct work under Other work', () => {
    expect(today).toContain('activeTrips.map');
    expect(today).toContain('Dispatch conflict');
    expect(today).toContain("title={hasTrips ? 'Other work' : 'Route queue'}");
  });

  it('registers Trip and stop workspaces on the existing native stack', () => {
    expect(rootLayout).toContain('name="trips/[id]"');
    expect(rootLayout).toContain('name="trips/[id]/stops/[stopId]"');
  });

  it('routes writes through the durable Trip queue and never calls the API in a screen', () => {
    expect(overview).toContain('queueTripExecution');
    expect(stop).toContain('queueTripExecution');
    expect(`${overview}\n${stop}\n${taskSection}`).not.toMatch(/apiRequest|\/api\/trips/);
  });

  it('requires a direct network /work read before replacing a terminal generation', () => {
    expect(tripQueue).toMatch(
      /['"]\/api\/mobile\/v1\/work['"][\s\S]*?tripWorkSchema,[\s\S]*?cache:\s*['"]no-store['"]/
    );
    expect(tripQueue).toContain('reviewBlockedTripExecution');
    expect(tripQueue).not.toContain('cachedApiRequest');
  });

  it('does not create a second executor or expose customer gross', () => {
    const shippedScreens = `${today}\n${overview}\n${stop}\n${taskSection}`;
    expect(shippedScreens).not.toMatch(/executeTrip|grossRate|customerGross/i);
    expect(shippedScreens).not.toMatch(/driver-outbox|apiRequest/);
  });

  it('renders delivery work before pickup work at a mixed stop', () => {
    expect(stop.indexOf('tasks={work.deliveries}')).toBeLessThan(
      stop.indexOf('tasks={work.pickups}')
    );
  });

  it('draws server road LineStrings while keeping the stop rail as its floor', () => {
    expect(routeMap).toContain('GeoJSONSource');
    expect(routeMap).toContain('type="line"');
    expect(routeMap).toContain('tripMapPins(stops)');
    expect(overview).toContain('<TripRouteMap');
    expect(overview.indexOf('<TripRouteMap')).toBeLessThan(
      overview.indexOf('title="Stop order"')
    );
  });

  it('scopes cached geometry by user/org/Trip/version and sends no token', () => {
    expect(routeGeometryHook).toContain('identity.userId');
    expect(routeGeometryHook).toContain('identity.orgId');
    expect(routeGeometryHook).toContain('identity.tripId');
    expect(routeGeometryHook).toContain('identity.tripVersion');
    expect(routeGeometryHook).toContain("cache: 'no-store'");
    expect(`${routeGeometryHook}\n${routeMap}`).not.toMatch(
      /MAPBOX_(PUBLIC_)?TOKEN|access_token|publicToken/
    );
  });

  it('attributes Mapbox directions and shows the driving-safety disclosure only with geometry', () => {
    expect(routeMap).toContain('showsMapboxGeometry ?');
    expect(routeMap).toContain('accessibilityRole="link"');
    expect(routeMap).toContain('Directions © Mapbox');
    expect(routeMap).toContain('Planning aid—follow road signs and traffic laws.');
  });
});
