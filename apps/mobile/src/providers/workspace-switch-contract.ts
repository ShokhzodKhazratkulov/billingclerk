export interface WorkspaceSwitchBacklog {
  inspections: number;
  driverCommands: number;
  tripCommands: number;
  ptiItems: number;
  operationsMessages: number;
  externalInspections?: number;
}

export function workspaceSwitchBacklogCount(
  backlog: WorkspaceSwitchBacklog
): number {
  return Object.values(backlog).reduce<number>((total, count) => total + (count ?? 0), 0);
}
