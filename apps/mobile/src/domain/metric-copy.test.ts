import { describe, expect, it } from 'vitest';
import { todayModel } from './today';
import { demoLoads } from './fixtures';
import type { AppRole, DashboardMetricKey } from './types';

const ROLES: AppRole[] = ['driver', 'dispatcher', 'accountant'];

/**
 * The Today fact strip pulls three metrics out of the driver model. It used to
 * match them by label and caption them with its own wording, which produced two
 * separate failures from one root cause: a renamed label blanked the driver's
 * pay to an em dash, and the strip called active-load money "Assigned pay".
 * Both are prevented by the metric owning its identity AND its copy.
 */
describe('dashboard metric copy', () => {
  it('gives every metric a stable key and both label forms', () => {
    for (const role of ROLES) {
      for (const metric of todayModel(role, demoLoads).metrics) {
        expect(metric.key, `${role} metric key`).toBeTruthy();
        expect(metric.label.trim().length).toBeGreaterThan(0);
        expect(metric.shortLabel.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('keeps short labels short enough for a three-up strip', () => {
    for (const role of ROLES) {
      for (const metric of todayModel(role, demoLoads).metrics) {
        // A three-up strip on a 375pt screen gives each caption a little over
        // a hundred points. Twelve characters is what survives that at the
        // body size the strip uses.
        expect(
          metric.shortLabel.length,
          `${metric.key} short label`
        ).toBeLessThanOrEqual(12);
      }
    }
  });

  it('never issues the same key twice for one role', () => {
    for (const role of ROLES) {
      const keys = todayModel(role, demoLoads).metrics.map((metric) => metric.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it('still exposes the three keys the driver Today strip reads', () => {
    const keys = new Set(
      todayModel('driver', demoLoads).metrics.map((metric) => metric.key)
    );
    const required: DashboardMetricKey[] = [
      'driver.activeLoads',
      'driver.pay',
      'driver.cod',
    ];
    for (const key of required) expect(keys.has(key)).toBe(true);
  });
});
