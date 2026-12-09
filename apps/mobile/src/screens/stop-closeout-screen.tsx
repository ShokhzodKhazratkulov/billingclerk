import { PtiWorkGateAction } from '@/pti/pti-work-gate-action';
import { ExternalLoadWorkspace } from "@/screens/external-load-workspace";
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useFocusEffect, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  ActionRow,
  ExceptionDisclosureRow,
  FieldAction,
  FieldAlert,
  mobileLayout,
  mobileSpacing,
  mobileTypography,
  ScreenIdentityHeader,
  useMobilePalette,
} from '@/design';
import { collectionPromptConflict } from '@/domain/trip-cod';
import { stopIdentity, stopPhaseForLoad } from '@/domain/stop';
import type { InspectionPhase } from '@/domain/types';
import {
  assertStopCloseout,
  conditionMarkCountsByVehicle,
  conditionSummaryForLoad,
  locallyAccountedVehicleIds,
} from '@/inspection/repository';
import {
  STOP_CLOSEOUT_COPY,
  stopCloseoutModel,
  type CodGate,
} from '@/inspection/stop-closeout-model';
import { stopConfirmCommand } from '@/inspection/stop-confirm-command';
import { codPromptQueryKey, fetchCodPrompt } from '@/lib/finance';
import { platformDeviceName } from '@/lib/platform-copy';
import { codReportRoute, mobileRoutes } from '@/navigation/routes';
import { useApp } from '@/providers/app-provider';
import { useOfflineSync } from '@/providers/offline-sync-provider';
import { stopIdentityMeta } from '@/screens/stop-workspace-contract';

/**
 * The Stop Closeout — what the driver is about to assert, and whose word it is.
 *
 * Every decision lives in `stop-closeout-model.ts` and is asserted in node.
 * This file draws the model and owns exactly three effects: reading this
 * device's accounting, asking the server whether the COD report exists, and
 * performing the closeout.
 *
 * The action does NOT send a composite. `workflow-server.ts` validates
 * `z.enum(DRIVER_WORKFLOW_COMMANDS)` and no composite executor exists in
 * `src/`; a 400 classifies as `blocked` with `nextAttemptAt: null`, terminal
 * for the life of the install. `assertStopCloseout` releases the confirms this
 * device already queued, and the ordinary outbox carries them.
 */
function NativeStopCloseoutScreen() {
  const palette = useMobilePalette();
  const router = useRouter();
  const { fontScale } = useWindowDimensions();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  const params = useLocalSearchParams<{ id: string }>();
  const { authenticationKey, executeWorkflow, getLoad, isDemo, isReady, profile } = useApp();
  const { loadSummaries, queueWorkflow, retryNow } = useOfflineSync();
  const load = getLoad(params.id);
  const phase: InspectionPhase | null = load ? stopPhaseForLoad(load) : null;
  const manifestIds = load?.vehicles.map((vehicle) => vehicle.id) ?? [];

  const [locallyAccounted, setLocallyAccounted] = useState<ReadonlySet<string>>(
    new Set()
  );
  const [markCounts, setMarkCounts] = useState<ReadonlyMap<string, number>>(
    new Map()
  );
  const [conditionSummary, setConditionSummary] = useState({
    marks: 0,
    vehiclesWithMarks: 0,
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // Only asked on a COD load, and only ever consulted through `codGate` below —
  // an unresolved query must never read as "no report exists". Never in demo
  // (M-41): demo has no server behind `authenticationKey: 'demo'`, and this
  // was the one demo screen still firing a live network call.
  const codQuery = useQuery({
    enabled: !isDemo && Boolean(load?.isCod) && authenticationKey !== null,
    queryKey: codPromptQueryKey(authenticationKey, params.id),
    queryFn: () => fetchCodPrompt(params.id),
  });

  useFocusEffect(
    useCallback(() => {
      if (!load || !phase) return;
      let mounted = true;
      void Promise.all([
        locallyAccountedVehicleIds(load.id, phase, manifestIds),
        conditionMarkCountsByVehicle(load.id, phase, manifestIds),
        conditionSummaryForLoad(load.id, phase, manifestIds),
      ])
        .then(([accounted, counts, summary]) => {
          if (!mounted) return;
          setLocallyAccounted(accounted);
          setMarkCounts(counts);
          setConditionSummary({
            marks: summary.marks,
            vehiclesWithMarks: summary.vehiclesWithMarks,
          });
        })
        .catch((cause: unknown) => {
          if (!mounted) return;
          setMessage(
            cause instanceof Error
              ? cause.message
              : 'Saved inspection data could not be read.'
          );
        });
      return () => {
        mounted = false;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [load?.id, phase])
  );

  if (!isReady) {
    return (
      <View style={[skeletonStyles.screen, { backgroundColor: palette.canvas }]}>
        <Text style={[skeletonStyles.text, { color: palette.muted }]}>
          Loading this stop…
        </Text>
      </View>
    );
  }

  if (!load || !phase) {
    return (
      <View style={[skeletonStyles.screen, { backgroundColor: palette.canvas }]}>
        <FieldAlert
          tone="warning"
          title="This load is not on this device"
          detail="Reconnect and open it from Today."
        />
      </View>
    );
  }

  // Three states, and the middle one matters: until the server answers, this
  // build does not know whether the COD report exists, and `unknown` must not
  // disable the driver's only action out of coverage.
  const cashConflict = codQuery.data ? collectionPromptConflict(codQuery.data.prompt, profile.driverId, null) : null;
  const codGate: CodGate = !load.isCod || phase !== (load.collectionStage ?? "Delivery")
    ? 'satisfied'
    : codQuery.data
      ? codQuery.data.prompt.existing && !cashConflict
        ? 'satisfied'
        : 'owed'
      : 'unknown';

  const offline = loadSummaries[load.id];
  const identity = stopIdentity(load, phase);
  const model = stopCloseoutModel({
    load,
    phase,
    locallyAccounted,
    conditionSummary,
    markCounts,
    cod: codGate,
    refusal: offline
      ? {
          reason: offline.reason,
          detail: offline.reasonDetail,
          error: offline.reasonError,
        }
      : null,
    deviceName: platformDeviceName,
  });

  const completeStop = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await assertStopCloseout(load.id, phase, manifestIds);
      if (model.action.requiresConnectivity) {
        // Nothing local carries this stop — every car was signed on another
        // device or before a reinstall — so `assertStopCloseout` had no session
        // to write and the confirm has to go in the foreground. A durable
        // assertion with no session to hang on would need a new store shape,
        // which this change does not add.
        await executeWorkflow(load.id, stopConfirmCommand(phase));
        // §18 item 16, on the path the outbox chain cannot see. That chain
        // fires off a `confirm-workflow` COMMAND reaching `done` in the
        // inspection queue, and this branch has no command at all — so without
        // this the one driver who took the foreground path would be the one
        // still asked to tap "Start transit" afterwards. Queued rather than
        // sent: the confirm above has already succeeded, so the load owes the
        // second half whether or not the radio survives the next second.
        await queueWorkflow(load.id, phase === 'Pickup' ? 'start-transit' : 'complete');
      }
      setMessage(STOP_CLOSEOUT_COPY.queued(platformDeviceName));
      // Never leave the driver on a spent screen. Today is the destination
      // rather than "the next stop": the loads payload has not refreshed yet,
      // and naming a next stop off a stale cache is a fabricated signal.
      router.replace(mobileRoutes.today as unknown as Href);
    } catch (cause) {
      setMessage(
        cause instanceof Error
          ? cause.message
          : 'This stop could not be completed.'
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView
      contentContainerStyle={styles.content}
      style={{ backgroundColor: palette.canvas }}>
      {/* The date was a BLUE badge here — the exact "blue date dot" spec §4
          forbids, and the thing the sibling stop screen had already fixed. It
          is meta text now, ahead of the address, through the one composer both
          screens share. The eyebrow is gone with it: the native header above
          already says "Close out stop" (spec §1). */}
      <ScreenIdentityHeader
        accessibilityLayout={accessibilityLayout}
        eyebrow=""
        subtitle={stopIdentityMeta(identity)}
        title={identity.placeLine}
      />

      {/* THE one sync sentence on this screen (D1-1). Four components used to
          narrate it: this line's predecessor (the progress strip), two lines
          in the summary card below, and an info banner under that. The two
          authorities stay separate clauses and are never summed. */}
      <Text
        accessibilityRole="text"
        maxFontSizeMultiplier={1.8}
        style={[styles.accountability, { color: palette.ink }]}>
        {model.accountabilityLine}
      </Text>

      {/* The condition CLAIM — the sentence that survives onto a bill of
          lading — is what is left of the summary block, and it needs no card
          chrome to be the one assertion on the screen. */}
      <Text
        maxFontSizeMultiplier={1.8}
        style={[styles.body, { color: palette.muted }]}>
        {model.conditionLine}
      </Text>

      {/* A refusal the driver has to ACT on keeps its banner. The 'waiting'
          one does not: its headline ("Signed on this device, not sent yet")
          is the accountability line above, restated a fourth time in a box
          (D1-1). Try again survives either way — it is the affordance, not
          the narration. */}
      <PtiWorkGateAction reason={offline?.reason} detail={offline?.reasonDetail} />
      {cashConflict ? <FieldAlert title="Collection needs dispatch review" detail={cashConflict} /> : null}
      {model.refusal ? (
        <View style={styles.list}>
          {model.refusal.audience === 'waiting' ? null : (
          <FieldAlert
            tone="danger"
            title={model.refusal.headline}
            // The refusal's OWN prose (or the missing angles), never the COD
            // authority sentence as a generic fallback (M-36) — that lives
            // only in the COD section below, gated on `load.isCod`.
            detail={
              model.refusal.missingAngles.length > 0
                ? `Missing: ${model.refusal.missingAngles.join(', ')}`
                : (model.refusal.detail ?? '')
            }
          />
          )}
          {model.refusal.retryable ? (
            <ActionRow
              disabled={busy}
              isLast
              onPress={() => void retryNow(load.id)}
              title="Try again"
            />
          ) : null}
        </View>
      ) : null}

      {model.blockers.length > 0 ? (
        <View style={styles.list}>
          <Text style={[styles.sectionTitle, { color: palette.ink }]}>
            Blockers
          </Text>
          {model.blockers.map((blocker) => (
            <ExceptionDisclosureRow
              key={blocker.id}
              defaultExpanded
              detail={blocker.detail}
              title={blocker.title}
              tone={blocker.tone}
            />
          ))}
        </View>
      ) : null}

      {model.cod ? (
        <View style={styles.list}>
          <ExceptionDisclosureRow
            defaultExpanded={model.cod.blocking}
            detail={cashConflict ?? model.cod.detail}
            subtitle={model.cod.amount}
            title={load.paymentMethod === 'COP' ? 'Cash on pickup' : 'Cash on delivery'}
            tone={model.cod.blocking ? 'danger' : 'info'}
          />
          {model.cod.blocking && !cashConflict ? (
            <ActionRow
              isLast
              onPress={() =>
                router.push(codReportRoute(load.id) as unknown as Href)
              }
              title={`Report ${load.paymentMethod === "COP" ? "COP" : "COD"}`}
            />
          ) : null}
        </View>
      ) : null}

      <View style={styles.list}>
        {model.rows.map((row) => (
          <ExceptionDisclosureRow
            key={row.id}
            defaultExpanded={row.defaultExpanded}
            detail={row.detail ?? undefined}
            subtitle={row.subtitle ?? undefined}
            title={row.title}
            tone={row.tone}
          />
        ))}
      </View>

      {/* Titled with the message, not with the screen's own name (D1-7). */}
      {message ? (
        <FieldAlert tone="info" title={message} detail="" />
      ) : null}

      <View style={styles.list}>
        <FieldAction
          disabled={!model.action.enabled || busy}
          haptic="confirmation"
          label={model.action.label}
          onPress={() => void completeStop()}
        />
        {model.action.disabledReason ? (
          <Text
            maxFontSizeMultiplier={1.8}
            style={[styles.note, { color: palette.muted }]}>
            {model.action.disabledReason}
          </Text>
        ) : null}
        {/* Why an enabled primary is honest while the line above says the
            office has confirmed nothing: this is what the tap sends (D1-6). */}
        {model.action.caption ? (
          <Text
            maxFontSizeMultiplier={1.8}
            style={[styles.note, { color: palette.muted }]}>
            {model.action.caption}
          </Text>
        ) : null}
        {model.notes.map((note) => (
          <Text
            key={note}
            maxFontSizeMultiplier={1.8}
            style={[styles.note, { color: palette.muted }]}>
            {note}
          </Text>
        ))}
      </View>
    </ScrollView>
  );
}

const skeletonStyles = StyleSheet.create({
  screen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: mobileSpacing[4],
    gap: mobileSpacing[3],
  },
  text: {
    ...mobileTypography.meta,
  },
});

const styles = StyleSheet.create({
  accountability: {
    ...mobileTypography.meta,
  },
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: mobileSpacing[4],
    paddingBottom: mobileLayout.bottomClearance,
    gap: mobileLayout.sectionGap,
  },
  sectionTitle: {
    ...mobileTypography.sectionTitle,
  },
  body: {
    ...mobileTypography.body,
  },
  note: {
    ...mobileTypography.meta,
  },
  list: {
    gap: mobileSpacing[2],
  },
});

export function StopCloseoutScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { getLoad } = useApp();
  const load = getLoad(id);
  return load?.cargoInspectionPolicy ? <ExternalLoadWorkspace load={load} /> : <NativeStopCloseoutScreen />;
}
