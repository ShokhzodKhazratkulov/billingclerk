import { memo, useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  capacityLabel,
  capacitySlots,
  exceptionRowState,
  type CapacityCounts,
  type CapacitySlot,
  type ExceptionTone,
} from './capacity-contract';
import {
  mobileLayout,
  mobileRadius,
  mobileSpacing,
  mobileTypography,
  useMobilePalette,
  type MobilePalette,
} from './foundation';
import { FieldPressable, StatusIndicator } from './mobile-components';
import { platformDeviceName } from '@/lib/platform-copy';

/**
 * The Kinetic Capacity primitives.
 *
 * Everything these DECIDE lives in `capacity-contract.ts` and is asserted
 * there: how many slots exist, what each one means, what the label says, and
 * whether a row expands. These functions own drawing and nothing else — which
 * is what makes the slot count untestable-by-regex but provable in node, since
 * the strip has no source of slots other than `capacitySlots`.
 */

function slotColor(slot: CapacitySlot, palette: MobilePalette): string {
  switch (slot) {
    case 'confirmed':
      return palette.capacityAssigned;
    case 'onDevice':
      // Not `capacityAssigned`: a car whose evidence is still on the phone has
      // not been confirmed by anyone, and drawing it the same as a confirmed
      // one is the visual version of the sum the label refuses to make.
      return palette.capacityUnknown;
    case 'waived':
      return palette.capacityUnknown;
    case 'awaiting':
      return palette.capacityAvailable;
  }
}

export const VehicleProgressStrip = memo(function VehicleProgressStrip({
  accessibilityLayout,
  confirmed,
  locallyAccounted,
  total,
  waived,
}: CapacityCounts & { accessibilityLayout: boolean }) {
  const palette = useMobilePalette();
  const counts = { confirmed, locallyAccounted, waived, total };
  const slots = capacitySlots(counts);
  const label = capacityLabel(counts, platformDeviceName);

  // The honest empty state: a load with no manifest gets a sentence, not a
  // strip of blank slots implying cars that are not there.
  if (slots.length === 0) {
    return (
      <Text
        accessibilityRole="text"
        maxFontSizeMultiplier={1.8}
        style={[styles.label, { color: palette.muted }]}>
        {label}
      </Text>
    );
  }

  return (
    <View
      accessibilityLabel={label}
      accessibilityRole="progressbar"
      style={[styles.strip, accessibilityLayout && styles.stripAccessibility]}>
      <View style={styles.slots}>
        {slots.map((slot, index) => (
          <View
            key={`${slot}-${index}`}
            style={[styles.slot, { backgroundColor: slotColor(slot, palette) }]}
          />
        ))}
      </View>
      {/* Mandatory beside the visual: colour never carries meaning alone. */}
      <Text maxFontSizeMultiplier={1.8} style={[styles.label, { color: palette.ink }]}>
        {label}
      </Text>
    </View>
  );
});

export const ExceptionDisclosureRow = memo(function ExceptionDisclosureRow({
  defaultExpanded,
  detail,
  subtitle,
  title,
  tone,
}: {
  defaultExpanded?: boolean;
  detail?: string;
  subtitle?: string;
  title: string;
  tone: ExceptionTone;
}) {
  const palette = useMobilePalette();
  const state = exceptionRowState({ tone, detail, defaultExpanded });
  const [expanded, setExpanded] = useState(state.expanded);
  const toggle = useCallback(() => setExpanded((value) => !value), []);

  const body = (
    <View style={styles.rowBody}>
      <View style={styles.rowText}>
        <Text maxFontSizeMultiplier={1.8} style={[styles.rowTitle, { color: palette.ink }]}>
          {title}
        </Text>
        {subtitle ? (
          <Text
            maxFontSizeMultiplier={1.8}
            style={[styles.rowSubtitle, { color: palette.muted }]}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {state.statusLabel ? (
        // ExceptionDisclosureRow's entire subtree only renders for a genuine
        // exception (ExceptionTone never covers the clean/terminal-good
        // case) — the SuperDispatch INOP idiom this row exists to draw, so
        // it keeps the compact filled pill explicitly rather than falling
        // through to the new dot default.
        <StatusIndicator
          appearance="pill"
          label={state.statusLabel}
          tone={tone === 'danger' ? 'danger' : tone === 'warning' ? 'warning' : 'info'}
        />
      ) : null}
    </View>
  );

  // A clean row is one quiet line. No chevron, nothing to press, and `detail`
  // is not rendered even if one was passed.
  if (!state.expandable) {
    return (
      <View style={[styles.row, { backgroundColor: palette.surface }]}>{body}</View>
    );
  }

  return (
    <View style={[styles.row, { backgroundColor: palette.surface }]}>
      <FieldPressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${title}, ${state.statusLabel}`}
        onPress={toggle}
        style={styles.rowPress}>
        {body}
      </FieldPressable>
      {expanded ? (
        <Text
          maxFontSizeMultiplier={1.8}
          style={[styles.rowDetail, { color: palette.muted }]}>
          {detail}
        </Text>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  strip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: mobileSpacing[2],
  },
  // At an accessibility text size the label needs the full width, so the strip
  // stacks rather than truncating the sentence that carries the meaning.
  stripAccessibility: {
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: mobileSpacing[1],
  },
  slots: {
    flexDirection: 'row',
    gap: 3,
    flexShrink: 1,
    flexWrap: 'wrap',
  },
  slot: {
    width: 12,
    height: 6,
    borderRadius: mobileRadius.pill,
  },
  label: {
    ...mobileTypography.meta,
    // §4: counts are tabular so the strip does not jitter as they change.
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  row: {
    borderRadius: mobileRadius.card,
    paddingHorizontal: mobileSpacing[3],
    paddingVertical: mobileSpacing[3],
    gap: mobileSpacing[2],
  },
  rowPress: {
    minHeight: mobileLayout.minimumTouchTarget,
    justifyContent: 'center',
  },
  rowBody: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: mobileSpacing[2],
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  rowTitle: mobileTypography.body,
  rowSubtitle: mobileTypography.meta,
  rowDetail: mobileTypography.meta,
});
