import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Guards for A13 — every way into a driver's work.
 *
 * The redirect is only worth anything if it is the ONLY live entry. A second
 * button, a second route, or a hardcoded tab target quietly restores the chain
 * it replaced, and nothing else in the suite would notice.
 */
const MOBILE_SRC = path.join(
  path.dirname(new URL(import.meta.url).pathname),
  '..'
);

/**
 * Source with comments removed.
 *
 * These guards look for constructs that must not be PRESENT. The comments
 * explain why each one is absent and name it to do so, so matching prose would
 * make every guard fail on its own explanation — which teaches the next author
 * to delete the explanation instead of keeping the property.
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

function read(relative: string): string {
  return stripComments(readFileSync(path.join(MOBILE_SRC, relative), 'utf8'));
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else if (/\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const LOAD_ROUTE = read('app/loads/[id].tsx');
const LOAD_DETAIL = read('screens/load-detail-screen.tsx');
const PANEL = read('components/driver-workflow-panel.tsx');

describe('the load route', () => {
  it('decides once, after the payload resolves', () => {
    // `getLoad` returns null while loading AND when the load is out of scope.
    // Acting before `isReady` renders "Load unavailable" and then yanks it away
    // from a driver who has already reached for the screen.
    // The skeleton must come BEFORE the redirect decision, not merely exist.
    expect(LOAD_ROUTE.indexOf('if (!isReady)')).toBeGreaterThan(-1);
    expect(LOAD_ROUTE.indexOf('if (!isReady)')).toBeLessThan(
      LOAD_ROUTE.lastIndexOf('shouldRedirectToStop')
    );
  });

  it('redirects rather than offering a second button', () => {
    expect(LOAD_ROUTE).toMatch(/<Redirect href=\{stopRoute\(id\)/);
    // The INTENTS argument is required, not optional decoration. Without it the
    // predicate reads only the server's state, so a driver who tapped "Arrived"
    // offline lands on load detail looking at a button they already pressed —
    // which is the dead end the whole durable-command slice exists to remove.
    expect(LOAD_ROUTE).toMatch(
      /shouldRedirectToStop\(profile\.role, load, loadIntents\[id\]\)/
    );
  });
});

describe('load detail holds no second way into the work', () => {
  it('renders the inspection panel read-only', () => {
    // It was a tappable card into the inspection, beside the Stop Workspace.
    expect(LOAD_DETAIL).toMatch(/<InspectionPanel content=\{inspectionContent\} detail=\{detail\}/);
    expect(LOAD_DETAIL).not.toMatch(/canInspect|driverCanInspect/);
  });

  it('no longer carries the temporary stop button A11 added', () => {
    expect(LOAD_DETAIL).not.toMatch(/stopRoute/);
  });

  it('keeps exactly one control that navigates into an inspection or camera', () => {
    // The manifest inside the workflow panel, which is the fallback for a load
    // whose cached state and server command disagree. Two would mean the old
    // duplicate is back.
    const pushes = LOAD_DETAIL.match(/inspectionRoute\(|guidedInspectionCameraRoute\(/g);
    expect(pushes ?? []).toHaveLength(1);
  });
});

describe('the legacy recovery path survives', () => {
  it('still runs the advancing command without a modal in front of it', () => {
    // `WORKFLOW_TRANSITIONS` is a strict from/to machine enforced server-side.
    // Removing the button without leaving a path out of
    // `PickupInspected`/`DeliveryInspected` strands those installs for good.
    expect(PANEL).toMatch(/void run\(command, \{/);
    expect(PANEL).not.toMatch(/Alert\.alert\(\s*'Complete this load\?'/);
  });

  it('routes no confirm command into a second inspection entry', () => {
    expect(PANEL).not.toMatch(/command === 'confirm-pickup-inspection' &&/);
    expect(PANEL).not.toMatch(/command === 'confirm-delivery-inspection' &&/);
  });
});

describe('the loads tab is never hardcoded', () => {
  it('is reached through the role, everywhere outside role-navigation', () => {
    // `mobileRoutes.loads` is not a visible tab for an accountant or a readonly
    // viewer, so a hardcoded target dismisses them onto a tab that is not there.
    const offenders = walk(MOBILE_SRC)
      .filter((file) => !file.endsWith('role-navigation.ts'))
      .filter((file) => !file.endsWith('entry-points.guard.test.ts'))
      .filter((file) =>
        /mobileRoutes\.loads\b/.test(stripComments(readFileSync(file, 'utf8')))
      )
      .map((file) => path.relative(MOBILE_SRC, file));
    expect(offenders).toEqual([]);
  });
});
