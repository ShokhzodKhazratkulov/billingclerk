import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TripCodPrompt } from '@/domain/trip-cod';
import { CodReportScreen } from './cod-report-screen';
import { StopCloseoutScreen } from './stop-closeout-screen';

const state = vi.hoisted(() => ({
  prompt: null as TripCodPrompt | null,
  method: 'COP',
  actions: new Map<string, boolean>(),
}));

vi.mock('react-native', async () => {
  const { createElement } = await import('react');
  const host = ({ children }: { children?: ReactNode }) => createElement('div', null, children);
  return { View: host, Text: host, ScrollView: host, ActivityIndicator: host, RefreshControl: host,
    Alert: { alert: vi.fn() }, Platform: { OS: 'ios' }, StyleSheet: { create: (value: unknown) => value },
    useWindowDimensions: () => ({ fontScale: 1 }),
  };
});
vi.mock('@/design', async () => {
  const { createElement } = await import('react');
  const host = ({ children, title, detail, subtitle, label }: { children?: ReactNode; title?: string; detail?: string; subtitle?: string; label?: string }) =>
    createElement('div', null, title, detail, subtitle, label, children);
  const action = ({ label, title, disabled }: { label?: string; title?: string; disabled?: boolean }) => {
    state.actions.set(label ?? title ?? '', disabled === true);
    return createElement('button', { disabled }, label ?? title);
  };
  return { FieldScreen: host, FieldAlert: host, StatusIndicator: host, ExceptionDisclosureRow: host,
    ScreenIdentityHeader: host, FieldAction: action, ActionRow: action,
    mobileLayout: {}, mobileSpacing: {}, mobileTypography: {}, ACCESSIBILITY_LAYOUT_SCALE: 1.5,
    useMobilePalette: () => ({}),
  };
});
vi.mock('@/design/form-components', async () => {
  const { createElement } = await import('react');
  return {
    FieldTextInput: ({ label }: { label: string }) => createElement('input', { 'aria-label': label }),
    // ChoiceChipGroup's label is accessibility-only; callers must draw visible copy.
    ChoiceChipGroup: ({ label, options }: { label: string; options: { label: string }[] }) =>
      createElement('div', { 'aria-label': label }, options.map(option => option.label).join(' ')),
  };
});
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: { prompt: state.prompt }, isPending: false, refetch: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('expo-router', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useLocalSearchParams: () => ({ id: 'load-1' }), useFocusEffect: () => undefined,
}));
vi.mock('@/lib/use-pull-to-refresh', () => ({ usePullToRefresh: () => ({ refreshing: false, onRefresh: vi.fn() }) }));
vi.mock('@/lib/finance', () => ({ fetchCodPrompt: vi.fn(), codPromptQueryKey: () => [], moneyWriteFailureMessage: () => '' }));
vi.mock('@/pti/pti-work-gate-action', () => ({ PtiWorkGateAction: () => null }));
vi.mock('@/screens/external-load-workspace', () => ({ ExternalLoadWorkspace: () => null }));
vi.mock('@/inspection/repository', () => ({
  assertStopCloseout: vi.fn(), locallyAccountedVehicleIds: vi.fn(), conditionMarkCountsByVehicle: vi.fn(), conditionSummaryForLoad: vi.fn(),
}));
vi.mock('@/providers/offline-sync-provider', () => ({ useOfflineSync: () => ({ loadIntents: {}, loadSummaries: {}, queueWorkflow: vi.fn(), queueCodReport: vi.fn(), queueTripExecution: vi.fn(), retryNow: vi.fn() }) }));
vi.mock('@/providers/app-provider', () => ({ useApp: () => ({
  authenticationKey: 'session', isDemo: false, isReady: true, getTrip: () => null,
  profile: { driverId: 'driver-1', capabilities: ['cod.report'] }, executeWorkflow: vi.fn(),
  getLoad: () => ({
    id: 'load-1', origin: 'Pickup yard', destination: 'Delivery yard',
    originLat: null, originLng: null, destLat: null, destLng: null,
    originAddress: null, destinationAddress: null, pickupDate: null, deliveryDate: null,
    originContact: null, destinationContact: null, isCod: true, codAmountCents: 12000,
    paymentMethod: state.method, collectionStage: state.method === 'COP' ? 'Pickup' : 'Delivery',
    vehicles: [{ id: 'vehicle-1', vehicleInfo: 'Car', vinLast6: null }],
    inspections: [], inspection: null, loadExceptions: [],
    workflow: { state: state.method === 'COP' ? 'PickupInspected' : 'DeliveryInspected' },
  }),
}) }));

beforeEach(() => {
  state.method = 'COP';
  state.actions.clear();
  state.prompt = {
    loadId: 'load-1', loadNumber: 'L-1', customerName: 'Customer', isCod: true,
    maxCollectibleCents: 12000, paymentMethod: 'COP', collectionStage: 'Pickup',
    acceptedInstrument: null, existing: null, canReport: true,
  };
});

describe('cash collection screen actions', () => {
  it('visibly labels the instrument choices and explains why a positive report needs a selection', () => {
    const markup = renderToStaticMarkup(createElement(CodReportScreen, { loadId: 'load-1' }));
    expect(markup).toContain('>Received as</div>');
    expect(markup).toContain('Required: choose how you received the collection before sending.');
    expect(state.actions.get('Send report')).toBe(true);
  });

  it.each(['COP', 'COD'])('names the %s stage and allows a missing report to be opened', method => {
    state.method = method;
    state.prompt!.paymentMethod = method;
    state.prompt!.collectionStage = method === 'COP' ? 'Pickup' : 'Delivery';
    const markup = renderToStaticMarkup(createElement(StopCloseoutScreen));
    expect(markup).toContain(method === 'COP' ? 'Cash on pickup' : 'Cash on delivery');
    expect(state.actions.has(`Report ${method}`)).toBe(true);
  });

  it('shows dispatch reconciliation instead of report/re-report when another driver reported collection', () => {
    state.prompt!.existing = {
      loadId: 'load-1', loadNumber: 'L-1', driverId: 'previous-driver', amountCents: 12000,
      outcome: 'full', note: null, collectedOn: '2026-09-11', reportedAt: '2026-09-11T10:00:00Z',
      acknowledged: false, tripScope: null, collectionStage: 'Pickup',
    };
    const closeout = renderToStaticMarkup(createElement(StopCloseoutScreen));
    expect(closeout).toContain('Contact dispatch to reconcile');
    expect(state.actions.has('Report COP')).toBe(false);
    const report = renderToStaticMarkup(createElement(CodReportScreen, { loadId: 'load-1' }));
    expect(report).toContain('Existing report:');
    expect(report).not.toContain('Collect at pickup');
    expect(state.actions.has('Send report')).toBe(false);
    expect(state.actions.has('Replace report')).toBe(false);
  });
});
