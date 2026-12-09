import { memo, useCallback } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import type { Cents, MobileLoad } from '@/domain/types';
import { mobileRadius, mobileTypography, useMobilePalette } from './foundation';
import { loadRowModel, stopDotTone, type StopDotState } from './load-row-contract';
import { FieldPressable } from './mobile-components';

/**
 * The Dispatch/Work list row (spec §2). ONE flat 64-68pt row: title (load
 * number + route), one muted meta line (status word · vehicle · driver ·
 * dates) carrying the amber exception word as its PREFIX, and a trailing
 * tabular amount on the title's baseline. No per-row card, no customer pill,
 * no car-in-circle, no driver chip: that badge-soup grammar (S4/M-04) is
 * gone. The row-shaping itself lives in `load-row-contract.ts`, asserted in
 * node.
 *
 * FIXED (slop wave A4). The trailing column used to stack the exception word
 * OVER the amount, so the widest thing in the row was a delay sentence: on
 * `owner__dispatch-all-filter__light.png` "Auction release pending" squeezed
 * the title down to "BC-10476 · Baltimore, M…" — the row lost the fact you
 * decide on — and the amount it pushed down ($1,150 on `driver__work__
 * light.png`) no longer lined up with the amounts above it. Now: the amount
 * is ALONE in the trailing slot, the exception rides the meta line as its
 * amber prefix (spec §2's "status is a meta prefix"), and the title may take
 * two lines. Amber stays on the exception word only; the amount is always
 * ink, whatever the row's state.
 */
export const LoadVehicleRow = memo(function LoadVehicleRow({
  accessibilityLayout,
  load,
  money,
  nextAction,
  onOpen,
  showDriver,
  showMoney = true,
}: {
  accessibilityLayout: boolean;
  load: MobileLoad;
  money: Cents | null;
  nextAction?: string | null;
  onOpen: (loadId: string) => void;
  showDriver: boolean;
  showMoney?: boolean;
}) {
  const palette = useMobilePalette();
  const open = useCallback(() => onOpen(load.id), [load.id, onOpen]);
  const row = loadRowModel(load, { money, nextAction, showDriver });

  return (
    <FieldPressable
      // The office's VERBATIM reason is what a screen reader hears, not the
      // two-word layout form the row draws (C-31).
      accessibilityLabel={[row.title, row.meta, row.exceptionDetail]
        .filter(Boolean)
        .join('. ')}
      accessibilityRole="button"
      onPress={open}
      pressedColor={palette.surfaceMuted}
      style={styles.row}>
      <View style={styles.copy}>
        <Text
          maxFontSizeMultiplier={1.6}
          numberOfLines={2}
          style={[styles.title, { color: palette.ink }]}>
          {row.title}
        </Text>
        <Text
          maxFontSizeMultiplier={1.9}
          numberOfLines={accessibilityLayout ? 4 : 2}
          style={[styles.meta, { color: palette.muted }]}>
          {row.exceptionWord ? (
            <Text style={{ color: palette.warning }}>{row.exceptionWord}</Text>
          ) : null}
          {row.exceptionWord ? ' · ' : null}
          {row.meta}
        </Text>
      </View>
      {showMoney ? (
        <View style={[styles.trailing, accessibilityLayout && styles.trailingAccessibility]}>
          <Text
            adjustsFontSizeToFit
            maxFontSizeMultiplier={1.7}
            minimumFontScale={0.72}
            numberOfLines={1}
            style={[styles.money, { color: palette.ink }]}>
            {row.money}
          </Text>
        </View>
      ) : null}
    </FieldPressable>
  );
});

export type TimelineStop = {
  address: string | null;
  date: string;
  evidenceState: string;
  id: string;
  kind: 'pickup' | 'delivery';
  place: string;
  phoneAvailable?: boolean;
  /**
   * The stop's own STATE, which is what colours its dot (spec §4, slop wave
   * A5). Optional on purpose: a screen that has not wired it yet renders the
   * quiet muted dot rather than a colour that claims something untrue. See
   * `stopDotTone` in `load-row-contract.ts`.
   */
  completed?: boolean;
  exception?: boolean;
};

/**
 * The route rail (the SuperDispatch grammar — reference `sd-4.png`): a
 * pickup dot and a delivery dot joined by a hairline connector, instead of
 * the earlier icon-in-a-box marker per stop. No wrapping card — a read-only
 * info section stays flat; the rail itself is what separates the two rows,
 * so the old horizontal divider between them is gone too.
 *
 * The connector is drawn by giving the whole per-stop row `alignItems:
 * 'stretch'` (the `StyleSheet.create` default — nothing below overrides it)
 * so the rail column's height always matches its stop's content column,
 * with the connector as a `flex: 1` fill below the dot. Two full-height
 * rail columns stacked with no gap between rows reads as one continuous
 * line from the pickup dot to the delivery dot.
 */
export function StopTimeline({
  accessibilityLayout,
  onCall,
  onRoute,
  stops,
}: {
  accessibilityLayout: boolean;
  onCall?: (stopId: string) => void;
  onRoute: (stopId: string) => void;
  stops: readonly TimelineStop[];
}) {
  return (
    <View accessibilityLabel={`${stops.length} route stops`}>
      {stops.map((stop, index) => (
        <TimelineStopRow
          accessibilityLayout={accessibilityLayout}
          isLast={index === stops.length - 1}
          key={stop.id}
          onCall={onCall}
          onRoute={onRoute}
          stop={stop}
        />
      ))}
    </View>
  );
}

function TimelineStopRow({
  accessibilityLayout,
  isLast,
  onCall,
  onRoute,
  stop,
}: {
  accessibilityLayout: boolean;
  isLast: boolean;
  onCall?: (stopId: string) => void;
  onRoute: (stopId: string) => void;
  stop: TimelineStop;
}) {
  const palette = useMobilePalette();
  const pickup = stop.kind === 'pickup';
  // The dot answers STATE, not stop type (`stopDotTone`, slop wave A5). The
  // measurement that used to sit here proved amber/green were legible on the
  // canvas; it never asked whether a signed pickup should be amber at all —
  // and per spec §4 it must not be. Legibility of these same three tokens is
  // still asserted by `contrast-gate.test.ts`.
  const dotState: StopDotState = {
    completed: stop.completed,
    exception: stop.exception,
  };
  const dotColor = {
    muted: palette.muted,
    success: palette.success,
    warning: palette.warning,
  }[stopDotTone(dotState)];

  return (
    <View style={styles.stop}>
      <View style={styles.stopRail}>
        <View style={[styles.stopDot, { backgroundColor: dotColor }]} />
        {isLast ? null : (
          <View style={[styles.stopConnector, { backgroundColor: palette.line }]} />
        )}
      </View>
      <View style={styles.stopContent}>
        <View style={[styles.stopLabelRow, accessibilityLayout && styles.stopLabelRowAccessibility]}>
          <Text maxFontSizeMultiplier={1.6} style={[styles.stopLabel, { color: palette.faint }]}>
            {pickup ? 'PICKUP' : 'DELIVERY'}
          </Text>
          <Text maxFontSizeMultiplier={1.8} style={[styles.stopDate, { color: palette.muted }]}>
            {stop.date}
          </Text>
        </View>
        <Text maxFontSizeMultiplier={1.8} style={[styles.stopPlace, { color: palette.ink }]}>
          {stop.place}
        </Text>
        <Text maxFontSizeMultiplier={2} style={[styles.stopAddress, { color: palette.muted }]}>
          {stop.address ?? 'Address not provided'}
        </Text>
        <Text maxFontSizeMultiplier={2} style={[styles.evidenceState, { color: palette.muted }]}>
          {stop.evidenceState}
        </Text>
        <View style={styles.stopActions}>
          {stop.phoneAvailable && onCall ? (
            <StopAction
              accessibilityLabel={`Call ${pickup ? 'pickup' : 'delivery'}`}
              icon="phone.fill"
              label="Call"
              onPress={() => onCall(stop.id)}
            />
          ) : null}
          <StopAction
            accessibilityLabel={`Navigate to ${pickup ? 'pickup' : 'delivery'}`}
            icon="arrow.triangle.turn.up.right.diamond.fill"
            label="Route"
            onPress={() => onRoute(stop.id)}
          />
        </View>
      </View>
    </View>
  );
}

/**
 * Compact inline action: icon + label, one row per stop, both Call and Route
 * at the same quiet weight — the SuperDispatch pair used to draw Route as a
 * full black-filled slab; that reads as elevation this flat rail did not
 * earn (rule 6), and `action` (Electric Blue) is reserved for a real button,
 * not a stop's secondary navigation shortcut. 36pt visual height stays under
 * `mobileLayout.minimumTouchTarget` (44) — `hitSlop` covers the gap so the
 * REAL hit target still clears the accessibility floor.
 */
function StopAction({
  accessibilityLabel,
  icon,
  label,
  onPress,
}: {
  accessibilityLabel: string;
  icon: 'phone.fill' | 'arrow.triangle.turn.up.right.diamond.fill';
  label: string;
  onPress: () => void;
}) {
  const palette = useMobilePalette();
  return (
    <FieldPressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      // Vertical-only hitSlop: Call and Route sit `stopActions.gap: 8` apart
      // horizontally, so an 8pt hitSlop on every edge (the old value) ate the
      // ENTIRE gutter and made the two hit rects overlap — a tap near the
      // seam could fire either action. Zero horizontal slop keeps the two
      // targets disjoint; the vertical slop still clears the 44pt floor
      // (36 + 2*8 = 52).
      hitSlop={{ top: 8, bottom: 8, left: 0, right: 0 }}
      onPress={onPress}
      restColor={palette.surfaceMuted}
      style={styles.stopAction}>
      <SymbolView name={icon} tintColor={palette.ink} size={14} />
      <Text maxFontSizeMultiplier={1.8} style={[styles.stopActionText, { color: palette.ink }]}>
        {label}
      </Text>
    </FieldPressable>
  );
}

const styles = StyleSheet.create({
  // The Dispatch/Work list row — flat, canvas-background, no card/border of
  // its own; the FlashList between rows draws the hairline (spec §2).
  row: {
    minHeight: 64,
    paddingVertical: 12,
    flexDirection: 'row',
    // Top-aligned, not centred: the trailing amount must sit on the TITLE's
    // baseline. Centring floated it against a two-line meta block, which is
    // how one row's $1,150 ended up a line below its neighbours' amounts
    // (`driver__work__light.png`).
    alignItems: 'flex-start',
    gap: 12,
  },
  copy: { flex: 1, minWidth: 0, gap: 3 },
  title: { flexShrink: 1, ...mobileTypography.rowTitle },
  meta: { flexShrink: 1, ...mobileTypography.meta },
  trailing: { alignItems: 'flex-end' },
  trailingAccessibility: { alignItems: 'flex-start', width: '100%' },
  money: { ...mobileTypography.numeric },
  // `stop` deliberately carries no `alignItems` override — the default
  // `stretch` is what makes `stopConnector` fill the row down to the next
  // dot; see the doc comment on `StopTimeline` above.
  stop: { flexDirection: 'row', gap: 12, paddingVertical: 10 },
  stopRail: { width: 10, alignItems: 'center' },
  stopDot: { width: 10, height: 10, borderRadius: mobileRadius.pill, marginTop: 4 },
  stopConnector: { flex: 1, width: StyleSheet.hairlineWidth, marginTop: 4 },
  stopContent: { flex: 1, minWidth: 0, gap: 3 },
  stopLabelRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: 8,
  },
  stopLabelRowAccessibility: { flexDirection: 'column', alignItems: 'flex-start' },
  stopLabel: { ...mobileTypography.overline },
  stopDate: { ...mobileTypography.meta, fontVariant: ['tabular-nums'] },
  stopPlace: { ...mobileTypography.rowTitle },
  stopAddress: { ...mobileTypography.meta },
  evidenceState: { ...mobileTypography.meta },
  stopActions: { flexDirection: 'row', justifyContent: 'flex-start', gap: 8, marginTop: 4 },
  stopAction: {
    minHeight: 36,
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  stopActionText: { ...mobileTypography.label },
});
