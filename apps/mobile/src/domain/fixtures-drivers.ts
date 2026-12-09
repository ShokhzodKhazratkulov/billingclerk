/**
 * The demo DRIVER ROSTER.
 *
 * Split out of `fixtures.ts` at this repository's 600-line ceiling, and it
 * belongs on its own seam anyway: `demoLoads` and `demoTeam` are DATA, and this
 * is the one place that reconciles them into the shape `MobileDriver` consumers
 * read.
 */
import { demoLoads, demoTeam } from './fixtures';
import type { AppRole, MobileDriver } from './types';

/**
 * The three demo drivers, as the roster the Team/Drivers tab reads.
 *
 * Smoke finding 5: Team says "0 drivers" on every role while the same demo data
 * shows Marcus Reed hauling loads and names Nina Alvarez and Owen Brooks on
 * two more. The disconnect is one line in `app-provider.tsx` — `drivers` is
 * forced to `[]` in demo — and that file is FROZEN for this wave, so this
 * exports the roster and nothing wires it yet. See this package's report.
 *
 * Built from `demoLoads` itself rather than a fourth hand-written list: a
 * roster that can disagree with the loads is the same class of defect as an
 * activity feed that can.
 */
export function visibleDemoDrivers(role: AppRole): MobileDriver[] {
  const seen = new Map<string, MobileDriver>();
  for (const load of demoLoads) {
    const driver = load.driver;
    if (!driver || seen.has(driver.id)) continue;
    const member = demoTeam.find((entry) => entry.id === driver.id);
    seen.set(driver.id, {
      id: driver.id,
      name: driver.name,
      phone: driver.phone,
      email: `${driver.name.split(' ')[0]?.toLowerCase()}@signal-lane.demo`,
      truckNumber: member?.role.split('· ')[1] ?? null,
      type: 'Company',
      status: 'Active',
      trailerType: null,
      operableOnly: false,
      unitCount: null,
      weeklyCarCapacity: null,
      availabilityStatus:
        member?.status === 'attention' ? 'OnLoad' : 'Available',
    } as MobileDriver);
  }
  const drivers = [...seen.values()];
  // A driver sees only themselves; every office role sees the whole roster —
  // the same rule `visibleDemoLoads` applies one row up.
  return role === 'driver'
    ? drivers.filter((driver) => driver.id === 'driver-001')
    : drivers;
}
