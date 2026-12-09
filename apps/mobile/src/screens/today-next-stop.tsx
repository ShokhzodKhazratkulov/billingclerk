import { useState } from 'react';
import { Alert, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import {
  containerFor,
  FieldAction,
  FieldPressable,
  InstrumentLabel,
  mobileLayout,
  mobileRadius,
  mobileSpacing,
  mobileTypography,
  useMobilePalette,
  type MobilePalette,
} from '@/design';
import { stopIdentity, stopPhaseForLoad } from '@/domain/stop';
import type { MobileLoad } from '@/domain/types';
import { loadRoute, stopRoute } from '@/navigation/routes';
import { mapDestinationUrl, mapUnavailableMessage } from '@/lib/map-links';
import { platformDeviceName } from '@/lib/platform-copy';
import { useApp } from '@/providers/app-provider';
import { useOfflineSync } from '@/providers/offline-sync-provider';
import {
  instructionPreview,
  NEXT_STOP_COPY,
  nextStopAction,
  nextStopSyncLine,
  retryFeedbackLine,
  syncLineHeadline,
  type RetryPhase,
} from './today-next-stop-contract';

/**
 * The Today NEXT STOP card.
 *
 * Moved out of `today-screen.tsx` in the same change that rebuilt it — that
 * file was at 491 of 600 and this rebuild would have pushed it over.
 *
 * The headline is the STOP, not the workflow command. The old card led with
 * `workflow.nextActionLabel`, which named a state machine rather than a place,
 * so a driver glancing at their phone read "Confirm pickup inspection" instead
 * of where they were going. Every decision this card makes lives in
 * `today-next-stop-contract.ts` and is asserted in node.
 *
 * Nothing here draws a time. There is no appointment-window column, no ETA
 * column and no routing service in this system (C-31).
 */
export function TodayNextStop({
  accessibilityLayout,
  compact,
  load,
}: {
  accessibilityLayout: boolean;
  compact: boolean;
  load: MobileLoad;
}) {
  const field = useMobilePalette();
  const router = useRouter();
  const { workflowPending } = useApp();
  const { loadIntents, loadSummaries, queueWorkflow, retryNow } = useOfflineSync();
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryPhase, setRetryPhase] = useState<RetryPhase>('idle');

  const phase = stopPhaseForLoad(load);
  const identity = stopIdentity(load, phase);
  const summary = loadSummaries[load.id];
  const action = nextStopAction(load, loadIntents[load.id]);
  const syncLine = nextStopSyncLine(summary, platformDeviceName);
  const preview = instructionPreview(identity.instructions);
  // Read at RENDER time from the summary the provider republished when the
  // pass finished — never captured before the await, or the settled line would
  // report the refusal the retry just cleared (C-4).
  const retryLine = retryFeedbackLine({
    phase: retryPhase,
    // The line the card is ALREADY showing, branch and all. Reading the raw
    // reason here let the settled line quote a refusal the card was not
    // reporting when a load held a blocked row and a retrying one at once.
    headline: syncLineHeadline(summary),
  });

  const openExternal = async (url: string, failureMessage: string) => {
    try {
      await Linking.openURL(url);
    } catch {
      Alert.alert('Action unavailable', failureMessage);
    }
  };

  const runAction = async () => {
    if (action.kind === 'open') {
      router.push(stopRoute(load.id) as unknown as Href);
      return;
    }
    setError(null);
    // A refusal is not a command to re-send. The intent is already in the
    // outbox under its own requestId, so enqueuing it again is a no-op; what
    // the driver is asking for is that the armed retry happen NOW. A refusal
    // nothing will clear (`retryable: false`) sends them to the load detail
    // panel, which is the only surface that explains why.
    if (action.kind === 'attention') {
      if (action.retryable) {
        // AWAITED into state. Before this, the promise was dropped and a
        // refusal that came straight back re-rendered the same banner — so a
        // repeated refusal was indistinguishable from a dead button.
        setRetryPhase('pending');
        try {
          await retryNow(load.id);
        } finally {
          setRetryPhase('settled');
        }
        return;
      }
      router.push(loadRoute(load.id) as unknown as Href);
      return;
    }
    try {
      // In place, and DURABLE. The driver is standing at the gate with the
      // phone in one hand; pushing a screen to confirm arrival puts a
      // navigation between them and the only thing they came here to do — and
      // a direct POST puts the radio there instead. This resolves on the write.
      await queueWorkflow(load.id, action.command, {
        captureLocation: action.captureLocation,
      });
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'That could not be saved.'
      );
    }
  };

  return (
    <View style={[styles.card, { backgroundColor: field.routeInstrument }]}>
      <View
        style={[styles.top, accessibilityLayout && styles.topAccessibility]}>
        <InstrumentLabel style={styles.label} tone="route">
          NEXT STOP
        </InstrumentLabel>
        <Text
          maxFontSizeMultiplier={1.8}
          style={[styles.loadNumber, { color: field.routeInstrumentMuted }]}>
          {load.loadNumber ?? 'Unnumbered'}
        </Text>
      </View>

      <Text
        maxFontSizeMultiplier={1.7}
        numberOfLines={compact ? 2 : 1}
        style={[styles.place, { color: field.routeInstrumentInk }]}>
        {identity.placeLine}
      </Text>
      {identity.addressLine ? (
        <Text
          maxFontSizeMultiplier={2}
          numberOfLines={2}
          style={[styles.address, { color: field.routeInstrumentMuted }]}>
          {identity.addressLine}
        </Text>
      ) : null}
      <Text
        maxFontSizeMultiplier={1.8}
        style={[styles.meta, { color: field.routeInstrumentMuted }]}>
        {phase} · {identity.vehicleCount}{' '}
        {identity.vehicleCount === 1 ? 'vehicle' : 'vehicles'} ·{' '}
        {identity.dayLabel}
      </Text>

      {preview.lines.length > 0 ? (
        <View style={styles.instructions}>
          {(expanded ? [identity.instructions ?? ''] : preview.lines).map(
            (line, index) => (
              <Text
                key={`${index}-${line.slice(0, 12)}`}
                maxFontSizeMultiplier={1.8}
                style={[styles.instructionLine, { color: field.routeInstrumentMuted }]}>
                {line}
              </Text>
            )
          )}
          {preview.hasMore ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              onPress={() => setExpanded((value) => !value)}>
              <Text
                maxFontSizeMultiplier={1.8}
                style={[styles.disclosure, { color: field.routeInstrumentInk }]}>
                {NEXT_STOP_COPY.fullInstructions}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {/* The blocker reads as a blocker. It used to be plain instrument ink
          between the facility hours and the primary — the same weight as
          "Dealer receiving closes at 5:00 PM", for the one line that says the
          driver cannot proceed. Amber is the spec's needs-you-now signal
          (§4), and `containerFor` is the only place its fill/ink pair is
          decided. */}
      {syncLine ? <BlockerLine field={field} text={syncLine} /> : null}
      {retryLine ? (
        <BlockerLine field={field} role="alert" text={retryLine} />
      ) : null}
      {error ? <BlockerLine field={field} role="alert" text={error} /> : null}

      <FieldAction
        disabled={workflowPending}
        haptic="confirmation"
        label={action.label}
        onPress={() => void runAction()}
        tone="instrument"
      />

      <View style={[styles.row, accessibilityLayout && styles.rowStacked]}>
        {/* Hidden rather than disabled when there is nothing to open: a
            Navigate button over an address nobody recorded promises a
            capability the device does not have. */}
        {identity.navigate.kind !== 'none' ? (
          <View style={styles.rowItem}>
            <InstrumentQuietAction
              field={field}
              label="Navigate"
              onPress={() =>
                void openExternal(
                  mapDestinationUrl(identity.navigate.value ?? ''),
                  mapUnavailableMessage('destination')
                )
              }
            />
          </View>
        ) : null}
        {identity.contact.kind === 'tel' ? (
          <View style={styles.rowItem}>
            <InstrumentQuietAction
              field={field}
              label="Contact"
              onPress={() =>
                void openExternal(
                  `tel:${identity.contact.value}`,
                  'That number could not be called from this device.'
                )
              }
            />
          </View>
        ) : identity.contact.kind === 'text' ? (
          // Free text like "Ask at the gate" is shown as text. Drawing a Call
          // button over it would offer a dial that cannot happen.
          <Text
            maxFontSizeMultiplier={1.8}
            style={[styles.contactText, { color: field.routeInstrumentMuted }]}>
            {identity.contact.display}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/**
 * The one line that says this stop cannot proceed, drawn as a signal.
 *
 * A dot plus the sentence inside the amber container `containerFor` decides —
 * fill and ink are a matched pair by construction, so it reads on the Midnight
 * chassis without inventing a token. Separated from the primary by
 * `sectionGap`, so the driver's eye lands on the blocker before the button.
 */
function BlockerLine({
  field,
  role = 'text',
  text,
}: {
  field: MobilePalette;
  role?: 'text' | 'alert';
  text: string;
}) {
  const container = containerFor(field, 'warning');
  return (
    <View
      accessibilityRole={role}
      style={[styles.blocker, { backgroundColor: container.fill }]}>
      <View style={[styles.blockerDot, { backgroundColor: container.glyph }]} />
      <Text
        maxFontSizeMultiplier={1.8}
        style={[styles.blockerText, { color: container.ink }]}>
        {text}
      </Text>
    </View>
  );
}

/**
 * A quiet secondary action drawn on the Midnight instrument chassis.
 *
 * The primary action already takes the instrument tone (lifted Electric
 * Blue). Navigate/Contact are secondary, so they take a translucent
 * instrument-line fill instead — never the light-surface `secondary` tone,
 * which reads as a stray white pill dropped on a dark card.
 */
function InstrumentQuietAction({
  field,
  label,
  onPress,
}: {
  field: MobilePalette;
  label: string;
  onPress: () => void;
}) {
  return (
    <FieldPressable
      accessibilityRole="button"
      onPress={onPress}
      restColor={field.instrumentLine}
      style={styles.quietAction}>
      <Text
        maxFontSizeMultiplier={1.8}
        style={[styles.quietActionText, { color: field.routeInstrumentInk }]}>
        {label}
      </Text>
    </FieldPressable>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: mobileRadius.card,
    padding: mobileSpacing[4],
    gap: mobileSpacing[2],
  },
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: mobileSpacing[2],
  },
  topAccessibility: {
    flexDirection: 'column',
    alignItems: 'flex-start',
  },
  label: {
    flexShrink: 1,
  },
  loadNumber: {
    ...mobileTypography.meta,
    fontVariant: ['tabular-nums'],
  },
  place: {
    ...mobileTypography.display,
  },
  address: {
    ...mobileTypography.body,
  },
  meta: {
    ...mobileTypography.meta,
  },
  instructions: {
    gap: mobileSpacing[1],
  },
  instructionLine: {
    ...mobileTypography.meta,
  },
  disclosure: {
    ...mobileTypography.meta,
    textDecorationLine: 'underline',
  },
  blocker: {
    marginTop: mobileLayout.sectionGap - mobileSpacing[2],
    flexDirection: 'row',
    alignItems: 'center',
    gap: mobileSpacing[2],
    paddingVertical: mobileSpacing[2],
    paddingHorizontal: mobileSpacing[3],
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
  },
  blockerDot: {
    width: 7,
    height: 7,
    borderRadius: mobileRadius.pill,
  },
  blockerText: {
    ...mobileTypography.meta,
    flex: 1,
  },
  row: {
    flexDirection: 'row',
    gap: mobileSpacing[2],
  },
  rowStacked: {
    flexDirection: 'column',
  },
  rowItem: {
    flex: 1,
  },
  contactText: {
    ...mobileTypography.meta,
    flex: 1,
  },
  quietAction: {
    minHeight: mobileLayout.primaryControlHeight,
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  quietActionText: {
    ...mobileTypography.bodyStrong,
  },
});
