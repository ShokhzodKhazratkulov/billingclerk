export const mobileRoutes = {
  today: '/(tabs)/today',
  loads: '/(tabs)/loads',
  operations: '/(tabs)/operations',
  inbox: '/(tabs)/inbox',
  more: '/(tabs)/more',
} as const;

export function loadRoute(id: string) {
  return {
    pathname: '/loads/[id]',
    params: { id },
  } as const;
}

export function newLoadRoute() {
  return '/loads/new' as const;
}

export function editLoadRoute(id: string) {
  return { pathname: '/loads/[id]/edit', params: { id } } as const;
}

export function loadDocumentsRoute(id: string) {
  return { pathname: '/loads/[id]/documents', params: { id } } as const;
}

export function tripRoute(id: string) {
  return {
    pathname: '/trips/[id]',
    params: { id },
  } as const;
}

export function tripStopRoute(tripId: string, stopId: string) {
  return {
    pathname: '/trips/[id]/stops/[stopId]',
    params: { id: tripId, stopId },
  } as const;
}

/**
 * The Stop Workspace — one load's pickup or delivery leg as a working surface.
 *
 * A route under the load rather than a tab of the load detail screen, so a push
 * notification and A13's rewired entry points can land on the stop itself. The
 * phase is DERIVED from `workflow.state` on arrival rather than carried as a
 * param: a stale param from a deep link opened an hour ago would show a driver
 * the pickup they already finished.
 */
export function stopRoute(id: string) {
  return {
    pathname: '/loads/[id]/stop',
    params: { id },
  } as const;
}

/**
 * The Stop Closeout — the summary the driver asserts before the load advances.
 *
 * A sibling of the workspace rather than a modal on top of it: the driver has
 * to be able to leave, fix a car, and come back, and a modal over a surface
 * that changed underneath it is how a stale summary gets signed.
 */
export function stopCloseoutRoute(id: string) {
  return {
    pathname: '/loads/[id]/stop/closeout',
    params: { id },
  } as const;
}

export function conversationRoute(id: string) {
  return {
    pathname: '/conversation/[id]',
    params: { id },
  } as const;
}

export function latestSettlementRoute() {
  return '/settlements/latest' as const;
}

export function expensesRoute() {
  return '/finance/expenses' as const;
}

export function codReportRoute(loadId: string) {
  return {
    pathname: '/finance/[loadId]/cod',
    params: { loadId },
  } as const;
}

export function tripCodReportRoute(input: {
  loadId: string;
  tripId: string;
  stopId: string;
  movementId: string;
}) {
  return {
    pathname: '/finance/[loadId]/cod',
    params: {
      loadId: input.loadId,
      tripId: input.tripId,
      stopId: input.stopId,
      movementId: input.movementId,
    },
  } as const;
}

export function inspectionRoute(
  id: string,
  phase: 'Pickup' | 'Delivery',
  vehicleId?: string,
  tripScope?: { tripId: string; stopId: string; movementId: string }
) {
  return {
    pathname: '/inspection/[id]',
    params: {
      id,
      phase,
      ...(vehicleId ? { vehicleId } : {}),
      ...(tripScope ?? {}),
    },
  } as const;
}

export function guidedInspectionCameraRoute(
  id: string,
  phase: 'Pickup' | 'Delivery',
  angle: string,
  vehicleId?: string,
  /**
   * The condition mark this trip to the camera is FOR. Present only when the
   * diagram opened the camera to shoot a close-up; the checklist path never
   * sets it. Its value must come from the session the last repository call
   * RETURNED — an edit to a mark that has been sent supersedes its id, and a
   * stale one reaches `enqueuePhoto` as a mark that is no longer there.
   */
  closeUpMarkId?: string,
  tripScope?: { tripId: string; stopId: string; movementId: string }
) {
  return {
    pathname: '/inspection/[id]/camera',
    params: {
      id,
      phase,
      angle,
      ...(vehicleId ? { vehicleId } : {}),
      ...(closeUpMarkId ? { closeUpMarkId } : {}),
      ...(tripScope ?? {}),
    },
  } as const;
}

/**
 * The whole-vehicle condition diagram.
 *
 * A full-screen ROUTE, not a modal. The angle-bound sheet it replaces was
 * presented inside the landscape camera, which is what forced its own
 * orientation table; a route carries `orientation: 'portrait_up'` in the Stack
 * and needs none. It also makes the surface reachable in the Simulator, where
 * `cameraPreview` stubs the camera and nothing inside it can be exercised.
 *
 * `closeUpMarkId` is present only when the camera is being opened FOR a mark;
 * the diagram itself never sets it.
 */
export function conditionDiagramRoute(
  id: string,
  phase: 'Pickup' | 'Delivery',
  vehicleId?: string,
  tripScope?: { tripId: string; stopId: string; movementId: string }
) {
  return {
    pathname: '/inspection/[id]/condition',
    params: {
      id,
      phase,
      ...(vehicleId ? { vehicleId } : {}),
      ...(tripScope ?? {}),
    },
  } as const;
}

export function canonicalLoadDeepLink(id: string): string {
  return `billingclerk://loads/${encodeURIComponent(id)}`;
}

export function ptiChecklistRoute(type: 'PreTrip' | 'PostTrip') {
  return {
    pathname: '/pti/[type]',
    params: { type },
  } as const;
}

/** The 49 CFR 396.13(b) prior-report gate. Reached from the Today card and,
 *  when the server says `reviewRequired`, enforced by the walk screen itself —
 *  a card-only route into it would be display-only (C-2). */
export function ptiPriorReportRoute(type: 'PreTrip' | 'PostTrip') {
  return {
    pathname: '/pti/[type]/prior',
    params: { type },
  } as const;
}

export function ptiReviewRoute(type: 'PreTrip' | 'PostTrip') {
  return {
    pathname: '/pti/[type]/review',
    params: { type },
  } as const;
}

export function ptiSignRoute(type: 'PreTrip' | 'PostTrip') {
  return {
    pathname: '/pti/[type]/sign',
    params: { type },
  } as const;
}

export function ptiSuccessRoute(type: 'PreTrip' | 'PostTrip') {
  return {
    pathname: '/pti/[type]/success',
    params: { type },
  } as const;
}

export function ptiHistoryRoute() {
  return '/pti/history' as const;
}

export function ptiDefectsRoute() {
  return '/pti/defects' as const;
}

export function messagesRoute() {
  return '/messages' as const;
}
