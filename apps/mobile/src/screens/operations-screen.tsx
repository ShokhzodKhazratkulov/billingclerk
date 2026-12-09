import { useCallback, useMemo, useState } from 'react';
import { Alert, StyleSheet, useWindowDimensions, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { canCreateDispatchLoad } from '@billingclerk/shared/dispatch-week-signals';
import { useLocalSearchParams, usePathname, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLoadArchiveSearch } from '@/lib/use-load-archive-search';
import { VehicleWaiverSheet } from '@/components/vehicle-waiver-sheet';
import {
  DispatchActions,
  OperationsCommandSheet,
  type OperationsCommand,
} from '@/components/operations-command-sheet';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  LoadVehicleRow,
  mobileLayout,
  triggerFieldHaptic,
  useMobilePalette,
} from '@/design';
import type {
  MobileLoad,
  MobileVehicleException,
  OperationsException,
} from '@/domain/types';
import { isActiveLoad } from '@/domain/load-scope';
import { ROLE_TAB_LABELS } from '@/domain/roles';
import { vehicleHasEvidence } from '@/domain/vehicle-progress';
import { useOperations } from '@/lib/operations';
import { loadRoute, newLoadRoute } from '@/navigation/routes';
import { nextStopAction } from '@/screens/today-next-stop-contract';
import { useApp } from '@/providers/app-provider';

import { resolveQueueFilterParam } from './operations-queue-contract';
import {
  FILTERS,
  QueueEmptyState,
  QueueHeader,
  type LoadFilter,
} from './operations-queue-header';

export function OperationsScreen() {
  const queue = useMobilePalette();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const { fontScale } = useWindowDimensions();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  const {
    assignDriver,
    drivers,
    error: appError,
    loads,
    operationsPending,
    profile,
    recordPhoneCheckin,
    refresh: refreshApp,
  } = useApp();
  const {
    error: operationsError,
    exceptions,
    isPending: operationsDataPending,
    refresh: refreshOperations,
    reportException,
    updateException,
  } = useOperations(profile);
  const router = useRouter();
  // This screen is mounted at BOTH `/(tabs)/operations` (title word: "Dispatch"
  // for an owner) and `/(tabs)/loads` (title word: "Work" for a driver) — the
  // route decides which of the role's two tab words is the correct title,
  // never a single hardcoded lookup (that bug shipped "My loads" as the
  // driver's Work-tab title, M-01-adjacent).
  const tabWord = pathname.startsWith('/loads')
    ? ROLE_TAB_LABELS[profile.role].loads
    : ROLE_TAB_LABELS[profile.role].operations;
  const [filter, setFilter] = useState<LoadFilter>('Active');
  // "All loads" on Today pushes here with `?filter=All` so the destination
  // actually shows every load rather than landing on this screen's own
  // default ("Active") — the two used to be pixel-identical whenever Active
  // and total counts differed. Applied by adjusting state during render
  // (React's documented alternative to an Effect for syncing state to a
  // changing value) rather than `useEffect` + `setState`, which both tabs
  // staying mounted would otherwise fire as an extra cascading render.
  const requestedFilter = useLocalSearchParams<{ filter?: string }>().filter;
  const [appliedFilterParam, setAppliedFilterParam] = useState<string | undefined>(undefined);
  if (requestedFilter !== appliedFilterParam) {
    setAppliedFilterParam(requestedFilter);
    const requested = resolveQueueFilterParam(requestedFilter);
    if (requested) setFilter(requested);
  }
  const [query, setQuery] = useState('');
  const { archiveLoads, isSearching, hasSearched } = useLoadArchiveSearch(
    query,
    loads
  );
  const [command, setCommand] = useState<OperationsCommand | null>(null);
  const [waiverLoadId, setWaiverLoadId] = useState<string | null>(null);
  const canDispatch = profile.capabilities.includes('dispatch.manage');
  const pending = operationsPending || operationsDataPending;
  const activeExceptions = useMemo(
    () =>
      new Map(
        exceptions
          .filter((exception) => exception.status !== 'Resolved')
          .map((exception) => [exception.loadId, exception])
      ),
    [exceptions]
  );
  const riskLoadIds = useMemo(
    () => new Set(activeExceptions.keys()),
    [activeExceptions]
  );
  // Vehicle-scoped exceptions, read off the LOAD rather than the exceptions
  // list. That list is capped at 200 rows org-wide and ordered so acknowledged
  // ones sort first, which means a busy tenant could push the very report this
  // release surface exists for out of the window — the action would silently
  // stop being offered and the load would be stuck again. The loads payload
  // carries each vehicle's own exception, so it cannot go missing while the
  // load itself is visible.
  //
  // Deliberately NOT filtered by exception status. Dispatch resolving a report
  // is reasonable when the car turns up, but resolving it does not give the
  // load its evidence; hiding the release action on `Resolved` would strand the
  // load exactly the way this whole change exists to prevent. What ends the
  // need for a release is the driver inspecting the car.
  const vehicleExceptions = useMemo(() => {
    const byLoad = new Map<string, MobileVehicleException[]>();
    for (const load of loads) {
      const rows = load.vehicles
        .map((vehicle) => vehicle.exception ?? null)
        .filter((row): row is MobileVehicleException => row !== null)
        .filter((row) => row.vehicleId !== null)
        .filter((row) => !vehicleHasEvidence(load, row.vehicleId as string));
      if (rows.length > 0) byLoad.set(load.id, rows);
    }
    return byLoad;
  }, [loads]);
  const counts = useMemo(
    () =>
      Object.fromEntries(
        FILTERS.map((value) => [
          value,
          loads.filter((load) => matchesFilter(load, value, riskLoadIds)).length,
        ])
      ) as Record<LoadFilter, number>,
    [loads, riskLoadIds]
  );
  const visible = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    const localMatches = loads.filter((load) => {
      const haystack = [
        load.loadNumber,
        load.origin,
        load.destination,
        load.vehicleInfo,
        // Both forms are in the haystack on purpose: the full VIN for a paste
        // off a gate pass, the last six for how a yard actually names the car.
        load.vin,
        load.vinLast6,
        ...load.vehicles.map((vehicle) => vehicle.vinLast6),
        load.customerName,
        load.driver?.name,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return (
        matchesFilter(load, filter, riskLoadIds) &&
        (!normalized || haystack.includes(normalized))
      );
    });

    if (normalized && archiveLoads.length > 0) {
      const filterMatches = archiveLoads.filter((load) =>
        matchesFilter(load, filter, riskLoadIds)
      );
      return filterMatches.length > 0
        ? [...localMatches, ...filterMatches]
        : [...localMatches, ...archiveLoads];
    }

    return localMatches;
  }, [archiveLoads, filter, loads, query, riskLoadIds]);
  const openLoad = useCallback(
    (loadId: string) => {
      void triggerFieldHaptic('selection');
      router.push(loadRoute(loadId));
    },
    [router]
  );

  const handleException = useCallback(
    (load: MobileLoad, exception: OperationsException | null) => {
      if (!exception) {
        setCommand({ load, mode: 'exception' });
        return;
      }
      const action =
        exception.status === 'Open' ? 'acknowledge' : 'resolve';
      const run = () => {
        void updateException({
          action,
          exceptionId: exception.id,
        }).catch(showCommandError);
      };
      if (action === 'resolve') {
        Alert.alert(
          'Resolve operations issue?',
          'The full report remains in activity history. The active load warning will clear.',
          [
            { style: 'cancel', text: 'Cancel' },
            { onPress: run, text: 'Resolve' },
          ]
        );
      } else {
        run();
      }
    },
    [updateException]
  );
  const renderLoad = useCallback(
    ({ item }: { item: MobileLoad }) => {
      const exception = activeExceptions.get(item.id) ?? null;
      return (
        <View style={styles.loadGroup}>
          <LoadVehicleRow
            accessibilityLayout={accessibilityLayout}
            load={item}
            money={
              profile.role === 'driver'
                ? item.driverPayCents
                : item.grossRateCents
            }
            nextAction={
              // The same words Today's NEXT STOP card uses, from the same
              // function. `workflow.nextActionLabel` is the server's name for a
              // state transition ("Confirm pickup inspection"); the list and
              // the card disagreeing about what one row is asking for is how a
              // driver learns to distrust both.
              profile.role === 'driver' ? nextStopAction(item).label : null
            }
            onOpen={openLoad}
            showDriver={profile.role !== 'driver'}
          />
          {canDispatch ? (
            <DispatchActions
              disabled={pending}
              exception={exception}
              load={item}
              onAssign={() => setCommand({ load: item, mode: 'assign' })}
              onCheckin={() => setCommand({ load: item, mode: 'checkin' })}
              onException={() => handleException(item, exception)}
              onReleaseVehicle={
                (vehicleExceptions.get(item.id)?.some((row) => row.waivedAt === null) ?? false)
                  ? () => setWaiverLoadId(item.id)
                  : undefined
              }
            />
          ) : null}
        </View>
      );
    },
    [
      accessibilityLayout,
      activeExceptions,
      canDispatch,
      handleException,
      openLoad,
      pending,
      profile.role,
      vehicleExceptions,
    ]
  );
  const refresh = async () => {
    await Promise.all([refreshApp(), refreshOperations()]);
  };

  return (
    <View style={[styles.screen, { backgroundColor: queue.canvas }]}>
      <FlashList
        contentContainerStyle={[styles.listContent, { paddingTop: insets.top + mobileLayout.screenGutter }]}
        data={visible}
        keyboardShouldPersistTaps="handled"
        ItemSeparatorComponent={() => <View style={[styles.separator, { backgroundColor: queue.line }]} />}
        keyExtractor={(item) => item.id}
        ListEmptyComponent={
          <QueueEmptyState
            filter={filter}
            hasQuery={query.trim().length > 0}
            hasSearched={hasSearched}
            isSearching={isSearching}
            queue={queue}
          />
        }
        ListHeaderComponent={
          <QueueHeader
            accessibilityLayout={accessibilityLayout}
            counts={counts}
            error={appError ?? operationsError}
            filter={filter}
            isSearching={isSearching}
            onCreate={canCreateDispatchLoad(profile.role) ? () => router.push(newLoadRoute()) : undefined}
            onFilter={setFilter}
            onQuery={setQuery}
            organizationName={profile.organizationName}
            profileRole={profile.role}
            query={query}
            queue={queue}
            title={tabWord}
            visibleCount={visible.length}
          />
        }
        onRefresh={refresh}
        refreshing={false}
        renderItem={renderLoad}
      />
      {/* FIX (M-02): with `headerShown={false}` there is no native bar to key
          `contentInsetAdjustmentBehavior` off, so the list scrolled fully
          under the status bar with nothing to mask it — a row's text could
          slide directly under the clock. A solid canvas-coloured surface the
          exact height of the safe-area top inset covers it instead. */}
      <View pointerEvents="none" style={[styles.statusBarMask, { height: insets.top, backgroundColor: queue.canvas }]} />
      <VehicleWaiverSheet
        disabled={pending}
        exceptions={waiverLoadId ? (vehicleExceptions.get(waiverLoadId) ?? []) : []}
        load={waiverLoadId ? (loads.find((row) => row.id === waiverLoadId) ?? null) : null}
        onClose={() => setWaiverLoadId(null)}
        onRestore={async (exceptionId, reason) => {
          await updateException({ action: 'restore', exceptionId, reason });
        }}
        onWaive={async (exceptionId, reason) => {
          await updateException({ action: 'waive', exceptionId, reason });
        }}
        visible={waiverLoadId !== null}
      />
      <OperationsCommandSheet
        command={command}
        disabled={pending}
        drivers={drivers}
        onAssign={async (driverId) => {
          if (command) await assignDriver(command.load.id, driverId);
        }}
        onClose={() => setCommand(null)}
        onReportException={async (input) => {
          if (command) {
            await reportException({ ...input, loadId: command.load.id });
          }
        }}
        onSubmitCheckin={async (note) => {
          if (command) await recordPhoneCheckin(command.load.id, note);
        }}
      />
    </View>
  );
}

function matchesFilter(
  load: MobileLoad,
  filter: LoadFilter,
  riskLoadIds: Set<string>
) {
  const atRisk = Boolean(load.delayReason) || riskLoadIds.has(load.id);
  return (
    filter === 'All' ||
    (filter === 'Active' && isActiveLoad(load) && !atRisk) ||
    // Matches the At-risk metric in today.ts: a cancelled load cannot be at
    // risk, so it must not appear here while the metric counts it as zero.
    (filter === 'At risk' && isActiveLoad(load) && atRisk) ||
    (filter === 'Delivered' && load.status === 'Delivered')
  );
}

function showCommandError(cause: unknown) {
  Alert.alert(
    'Dispatch command failed',
    cause instanceof Error
      ? cause.message
      : 'The operation could not be completed.'
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  listContent: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingBottom: mobileLayout.bottomClearance,
  },
  // A real hairline between rows/load-groups (spec §2), not a bare gap.
  separator: { height: StyleSheet.hairlineWidth, marginVertical: 12 },
  loadGroup: { gap: 8 },
  statusBarMask: { position: 'absolute', top: 0, left: 0, right: 0 },
});
