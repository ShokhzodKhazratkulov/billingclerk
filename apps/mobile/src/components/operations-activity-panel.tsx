import { StyleSheet, Text, View } from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import { FieldPressable, mobileRadius, mobileTypography, useMobilePalette } from '@/design';
import type { OperationsActivityEvent } from '@/domain/types';
import { useLoadOperationsActivity } from '@/lib/operations';
import { useApp } from '@/providers/app-provider';

export function OperationsActivityPanel({ loadId }: { loadId: string }) {
  const palette = useMobilePalette();
  const { profile } = useApp();
  const { error, events, isLoading, refresh } = useLoadOperationsActivity(
    profile,
    loadId
  );
  const visible = events.slice(0, 8);

  return (
    <View style={styles.section}>
      <View style={styles.heading}>
        <Text style={[styles.label, { color: palette.ink }]}>Activity</Text>
        <FieldPressable
          accessibilityLabel="Refresh load activity"
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => void refresh()}>
          <SymbolView
            name="arrow.clockwise"
            tintColor={palette.muted}
            size={16}
          />
        </FieldPressable>
      </View>
      <View style={styles.timeline}>
        {isLoading ? (
          <ActivityEmpty label="Loading live history…" />
        ) : error ? (
          // A transport error is not the same fact as an empty list — it gets
          // its own honest copy plus a retry glyph, never the amber error
          // tone borrowed for a demo-empty timeline (M-10).
          <ActivityRetry onRetry={() => void refresh()} />
        ) : visible.length === 0 ? (
          <ActivityEmpty label="No activity yet" />
        ) : (
          visible.map((event, index) => (
            <ActivityRow
              event={event}
              key={event.id}
              last={index === visible.length - 1}
            />
          ))
        )}
      </View>
    </View>
  );
}

function ActivityRow({
  event,
  last,
}: {
  event: OperationsActivityEvent;
  last: boolean;
}) {
  const palette = useMobilePalette();
  const color =
    event.kind === 'exception'
      ? palette.warning
      : event.kind === 'workflow'
        ? palette.success
        : event.kind === 'message'
          ? palette.info
          : palette.muted;
  return (
    <View
      style={[
        styles.row,
        !last && {
          borderBottomColor: palette.line,
          borderBottomWidth: StyleSheet.hairlineWidth,
        },
      ]}>
      <View style={[styles.dot, { backgroundColor: color }]} />
      <View style={styles.copy}>
        <Text style={[styles.title, { color: palette.ink }]}>{event.label}</Text>
        {event.detail ? (
          <Text numberOfLines={2} style={[styles.detail, { color: palette.muted }]}>
            {event.detail}
          </Text>
        ) : null}
        <Text style={[styles.meta, { color: palette.faint }]}>
          {event.actor ? `${event.actor} · ` : ''}
          {formatActivityTime(event.createdAt)}
        </Text>
      </View>
    </View>
  );
}

function ActivityEmpty({ label }: { label: string }) {
  const palette = useMobilePalette();
  return <Text style={[styles.empty, { color: palette.muted }]}>{label}</Text>;
}

/** Transport error, honest copy + a retry glyph — never the amber error tone. */
function ActivityRetry({ onRetry }: { onRetry: () => void }) {
  const palette = useMobilePalette();
  return (
    <FieldPressable
      accessibilityLabel="Couldn't load activity. Retry."
      accessibilityRole="button"
      onPress={onRetry}
      style={styles.retryRow}>
      <Text style={[styles.empty, { color: palette.muted }]}>{"Couldn't load activity"}</Text>
      <SymbolView name="arrow.clockwise" tintColor={palette.muted} size={14} />
    </FieldPressable>
  );
}

function formatActivityTime(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(value));
}

const styles = StyleSheet.create({
  section: { gap: 10 },
  heading: {
    minHeight: 28,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  label: { ...mobileTypography.sectionTitle },
  // Flat on the canvas — dot + hairline rows, like every other list on this
  // screen (Handoff notes, Financials). This was the only carded section,
  // reading as elevated for no reason (`mobileRadius`/`palette.surface` both
  // gone; kept the horizontal inset).
  timeline: {
    paddingHorizontal: 14,
  },
  row: { minHeight: 68, paddingVertical: 12, flexDirection: 'row', gap: 11 },
  dot: { width: 8, height: 8, borderRadius: mobileRadius.pill, marginTop: 5 },
  copy: { flex: 1, minWidth: 0, gap: 3 },
  title: { ...mobileTypography.label },
  detail: { ...mobileTypography.micro },
  meta: { ...mobileTypography.micro },
  empty: { paddingVertical: 24, textAlign: 'center', ...mobileTypography.label },
  retryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 24,
  },
});
