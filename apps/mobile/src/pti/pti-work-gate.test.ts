import { describe, expect, it } from 'vitest';
import { demoPtiToday } from './pti-demo-fixtures';
import { ptiWorkGateAction } from './pti-work-gate';

describe('PTI work refusal action', () => {
  it('does not turn another refusal into a PTI task', () => {
    expect(ptiWorkGateAction('trip_custody_blocked', { details: { reason: 'assignment_changed' } })).toBeNull();
  });
  it('opens a saved report from the nested Trip refusal and explains location review', () => {
    expect(ptiWorkGateAction('trip_custody_blocked', { details: { pti: { reason: 'pti_location_required', inspectionId: 'report-1' } } })).toMatchObject({ destination: { pathname: '/pti/report', params: { id: 'report-1' } }, message: expect.stringContaining('Dispatch must authorize') });
  });
  it('uses Today when assignment or exact operation context is unavailable', () => {
    expect(ptiWorkGateAction('pti_equipment_required', null)).toMatchObject({ destination: '/(tabs)/today', message: expect.stringContaining('Dispatch must assign') });
    expect(ptiWorkGateAction('pti_required', { pti: { reason: 'pti_required', phase: 'afterUnloading', operation: { kind: 'load', id: 'load-1' } } })).toMatchObject({ destination: '/(tabs)/today' });
  });
  it('routes only the matching operation and assigned rig into the checklist', () => {
    const today = demoPtiToday();
    const equipment = today.equipmentOptions[0]!;
    today.operationTasks = [{ purpose: 'afterUnloading', operation: { kind: 'load', id: 'load-1' }, equipmentId: equipment.id, label: 'Load 1', inspectionId: null, locationRequired: false, required: true }];
    const detail = { pti: { reason: 'pti_required', phase: 'afterUnloading', operation: { kind: 'load', id: 'load-1' } } };
    expect(ptiWorkGateAction('pti_required', detail, today)).toMatchObject({ destination: { pathname: '/pti/[type]', params: { type: 'PostTrip', purpose: 'afterUnloading', operationId: 'load-1', equipmentId: equipment.id } } });
    expect(ptiWorkGateAction('pti_required', detail, { ...today, equipmentOptions: [] })).toMatchObject({ destination: '/(tabs)/today' });
  });
  it('rejects route-like report IDs', () => {
    expect(ptiWorkGateAction('pti_required', { reason: 'pti_required', inspectionId: '../../other' })).toMatchObject({ destination: '/(tabs)/today' });
  });
});
