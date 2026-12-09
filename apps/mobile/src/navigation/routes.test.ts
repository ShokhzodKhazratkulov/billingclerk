import { describe, expect, it } from 'vitest';
import {
  canonicalLoadDeepLink,
  codReportRoute,
  conditionDiagramRoute,
  conversationRoute,
  expensesRoute,
  guidedInspectionCameraRoute,
  inspectionRoute,
  latestSettlementRoute,
  loadRoute,
  mobileRoutes,
  stopRoute,
  tripRoute,
  tripCodReportRoute,
  tripStopRoute,
} from './routes';

describe('canonical mobile routes', () => {
  it('uses stable plural load routes independent of a source tab', () => {
    expect(loadRoute('load-123')).toEqual({
      pathname: '/loads/[id]',
      params: { id: 'load-123' },
    });
    expect(canonicalLoadDeepLink('load/123')).toBe(
      'billingclerk://loads/load%2F123'
    );
  });

  it('keeps Trip and Trip-stop identity explicit in native stack routes', () => {
    expect(tripRoute('trip-123')).toEqual({
      pathname: '/trips/[id]',
      params: { id: 'trip-123' },
    });
    expect(tripStopRoute('trip-123', 'stop-9')).toEqual({
      pathname: '/trips/[id]/stops/[stopId]',
      params: { id: 'trip-123', stopId: 'stop-9' },
    });
  });

  it('carries no phase on the stop route, so a stale deep link cannot pin one', () => {
    // The phase is derived from `workflow.state` on arrival. A param would let
    // a notification opened an hour ago reopen a pickup the driver finished.
    expect(stopRoute('load-123')).toEqual({
      pathname: '/loads/[id]/stop',
      params: { id: 'load-123' },
    });
  });

  it('keeps inspection phase and optional vehicle identity explicit', () => {
    expect(inspectionRoute('load-123', 'Pickup')).toEqual({
      pathname: '/inspection/[id]',
      params: { id: 'load-123', phase: 'Pickup' },
    });
    expect(inspectionRoute('load-123', 'Delivery', 'vehicle-9')).toEqual({
      pathname: '/inspection/[id]',
      params: {
        id: 'load-123',
        phase: 'Delivery',
        vehicleId: 'vehicle-9',
      },
    });
    expect(
      guidedInspectionCameraRoute(
        'load-123',
        'Pickup',
        'vin',
        'vehicle-9'
      )
    ).toEqual({
      pathname: '/inspection/[id]/camera',
      params: {
        id: 'load-123',
        phase: 'Pickup',
        angle: 'vin',
        vehicleId: 'vehicle-9',
      },
    });
  });

  it('carries a close-up mark only when the camera is opened FOR one', () => {
    // The checklist path must never carry it: a stray closeUpMarkId puts the
    // camera in close-up mode, and a close-up satisfies no required angle, so
    // the driver would shoot eight photos and still be told the walk-around is
    // incomplete.
    expect(
      guidedInspectionCameraRoute('load-123', 'Pickup', 'left', 'vehicle-9')
        .params
    ).not.toHaveProperty('closeUpMarkId');
    expect(
      guidedInspectionCameraRoute(
        'load-123',
        'Pickup',
        'left',
        'vehicle-9',
        'mark-7'
      )
    ).toEqual({
      pathname: '/inspection/[id]/camera',
      params: {
        id: 'load-123',
        phase: 'Pickup',
        angle: 'left',
        vehicleId: 'vehicle-9',
        closeUpMarkId: 'mark-7',
      },
    });
    // A close-up on a single-VIN load still needs its mark.
    expect(
      guidedInspectionCameraRoute(
        'load-123',
        'Delivery',
        'front',
        undefined,
        'mark-7'
      ).params
    ).toEqual({
      id: 'load-123',
      phase: 'Delivery',
      angle: 'front',
      closeUpMarkId: 'mark-7',
    });
  });

  it('routes the condition diagram to its own portrait screen', () => {
    // A route, not a modal inside the landscape camera. The pathname is what
    // the Stack.Screen with `orientation: portrait_up` is keyed on.
    expect(conditionDiagramRoute('load-123', 'Pickup')).toEqual({
      pathname: '/inspection/[id]/condition',
      params: { id: 'load-123', phase: 'Pickup' },
    });
    expect(conditionDiagramRoute('load-123', 'Delivery', 'vehicle-9')).toEqual({
      pathname: '/inspection/[id]/condition',
      params: {
        id: 'load-123',
        phase: 'Delivery',
        vehicleId: 'vehicle-9',
      },
    });
  });

  it('uses a stable conversation detail route', () => {
    expect(conversationRoute('conversation-123')).toEqual({
      pathname: '/conversation/[id]',
      params: { id: 'conversation-123' },
    });
  });

  it('uses a stable latest-settlement detail route', () => {
    expect(latestSettlementRoute()).toBe('/settlements/latest');
  });

  it('uses stable finance routes for expenses and the COD field report', () => {
    expect(expensesRoute()).toBe('/finance/expenses');
    expect(codReportRoute('load-123')).toEqual({
      pathname: '/finance/[loadId]/cod',
      params: { loadId: 'load-123' },
    });
    expect(
      tripCodReportRoute({
        loadId: 'load-123',
        tripId: 'trip-1',
        stopId: 'stop-2',
        movementId: 'movement-3',
      })
    ).toEqual({
      pathname: '/finance/[loadId]/cod',
      params: {
        loadId: 'load-123',
        tripId: 'trip-1',
        stopId: 'stop-2',
        movementId: 'movement-3',
      },
    });
  });

  it('carries exact Trip inspection scope through every evidence route', () => {
    const scope = {
      tripId: 'trip-1',
      stopId: 'stop-2',
      movementId: 'movement-3',
    };
    expect(inspectionRoute('load-1', 'Delivery', 'vehicle-1', scope).params).toMatchObject(
      scope
    );
    expect(
      guidedInspectionCameraRoute(
        'load-1',
        'Delivery',
        'front',
        'vehicle-1',
        undefined,
        scope
      ).params
    ).toMatchObject(scope);
    expect(conditionDiagramRoute('load-1', 'Delivery', 'vehicle-1', scope).params).toMatchObject(
      scope
    );
  });

  it('defines only the currently supported top-level paths', () => {
    expect(mobileRoutes).toEqual({
      today: '/(tabs)/today',
      loads: '/(tabs)/loads',
      operations: '/(tabs)/operations',
      inbox: '/(tabs)/inbox',
      more: '/(tabs)/more',
    });
  });
});
