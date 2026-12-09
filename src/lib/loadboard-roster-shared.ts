/** Client-safe roster/lane rules. Keep this module free of server imports (C-8). */

export interface LoadboardRosterResponse {
  /** null means no AppConfig row: show every active driver. */
  driverIds: string[] | null;
}

export interface RosterDriver {
  id: string;
  name: string;
  type?: string | null;
  status?: string | null;
}

export interface RosterLoad {
  driverId?: string | null;
}

export interface LoadboardLane {
  key: string;
  driverId: string | null;
  name: string;
  type: string | null;
  inactive: boolean;
  quickAddDriver: boolean;
}

export const LOADBOARD_UNASSIGNED = "unassigned";

/**
 * Curated active drivers render alphabetically. A hidden/inactive driver with
 * visible freight is added back so roster management can never hide load data.
 * Unassigned remains pinned last by the owner's 2026-07-15 decision.
 */
export function buildLoadboardLanes(
  drivers: RosterDriver[],
  visibleLoads: RosterLoad[],
  rosterDriverIds: string[] | null
): LoadboardLane[] {
  const withLoads = new Set(
    visibleLoads.flatMap((load) => (load.driverId ? [load.driverId] : []))
  );
  const roster = rosterDriverIds === null ? null : new Set(rosterDriverIds);
  const included = new Set<string>();

  const known = drivers
    .filter((driver) => {
      const active = driver.status !== "Inactive";
      const curated = active && (roster === null || roster.has(driver.id));
      return curated || withLoads.has(driver.id);
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
    .map<LoadboardLane>((driver) => {
      included.add(driver.id);
      const active = driver.status !== "Inactive";
      const curated = active && (roster === null || roster.has(driver.id));
      return {
        key: driver.id,
        driverId: driver.id,
        name: driver.name,
        type: driver.type ?? null,
        inactive: !active,
        quickAddDriver: curated,
      };
    });

  for (const driverId of withLoads) {
    if (included.has(driverId)) continue;
    known.push({
      key: driverId,
      driverId,
      name: "Unknown driver",
      type: null,
      inactive: false,
      quickAddDriver: false,
    });
  }

  known.push({
    key: LOADBOARD_UNASSIGNED,
    driverId: null,
    name: "Unassigned",
    type: null,
    inactive: false,
    quickAddDriver: false,
  });
  return known;
}

