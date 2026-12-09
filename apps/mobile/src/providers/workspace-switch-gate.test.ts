import { describe, expect, it } from 'vitest';
import { workspaceSwitchBacklogCount } from './workspace-switch-contract';

describe('workspace switch gate', () => {
  it('counts every tenant-sensitive durable queue', () => {
    expect(
      workspaceSwitchBacklogCount({
        inspections: 2,
        driverCommands: 1,
        tripCommands: 3,
        ptiItems: 1,
        operationsMessages: 2,
      })
    ).toBe(9);
  });

  it('permits switching only when all queues are empty', () => {
    expect(
      workspaceSwitchBacklogCount({
        inspections: 0,
        driverCommands: 0,
        tripCommands: 0,
        ptiItems: 0,
        operationsMessages: 0,
      })
    ).toBe(0);
  });
});
