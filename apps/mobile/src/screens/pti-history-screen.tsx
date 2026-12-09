import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useState } from 'react';
import { useRouter } from 'expo-router';
import { SymbolView } from '@/components/symbol-view';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  FieldAlert,
  FieldScreen,
  FieldPressable,
  FieldAction,
  mobileLayout,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import { formatDateUTC } from '@/domain/format';
import { usePtiHistory } from '@/pti/use-pti';
import type { PtiHistoryRow } from '@/pti/pti-schemas';
import { ptiDurationFlagLabel } from './pti-history-screen-contract';
import { PtiLocalReports } from './pti-local-reports';

/** A minimal PTI history list: shift date, type, defect count, safe badge —
 *  reachable from the success screen's "View inspection history" link. */
export function PtiHistoryScreen() {
  const palette = useMobilePalette();
  const { fontScale } = useWindowDimensions();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  const [includeArchived, setIncludeArchived] = useState(false);
  const query = usePtiHistory(30, includeArchived);
  const rows = query.data?.data.inspections ?? [];

  return (
    <FieldScreen contentContainerStyle={styles.content}>
      <PtiLocalReports />
      <FieldAction label={includeArchived ? 'Hide archived reports' : 'Show archived reports'} onPress={() => setIncludeArchived(!includeArchived)} />
      {/* No header component: the native header already says "Inspection
          history" — the old eyebrow/title/badge triple repeated it a third
          time over. One meta line carries the actual new information. */}
      <Text style={[styles.countLine, { color: palette.muted }]}>
        Last 30 days · {rows.length} {rows.length === 1 ? 'inspection' : 'inspections'}
      </Text>

      {query.error && rows.length === 0 ? (
        <FieldAlert
          detail="Reconnect to load your inspection history."
          title="History unavailable offline"
          tone="danger"
        />
      ) : null}

      {!query.isLoading && rows.length === 0 && !query.error ? (
        <Text style={{ color: palette.muted }}>No inspections logged yet.</Text>
      ) : null}

      <View style={[styles.list, { backgroundColor: palette.surface }]}>
        {rows.map((row, index) => (
          <HistoryRow
            accessibilityLayout={accessibilityLayout}
            isLast={index === rows.length - 1}
            key={row.id}
            row={row}
          />
        ))}
      </View>
    </FieldScreen>
  );
}

function HistoryRow({
  accessibilityLayout,
  isLast,
  row,
}: {
  accessibilityLayout: boolean;
  isLast: boolean;
  row: PtiHistoryRow;
}) {
  const palette = useMobilePalette();
  const router = useRouter();
  const flagLabel = ptiDurationFlagLabel(row.flaggedQuick);
  return (
    <FieldPressable accessibilityRole="button" accessibilityLabel={`View ${row.type === 'PreTrip' ? 'pre-trip' : 'post-trip'} report for ${formatDateUTC(row.shiftDate)}. ${row.equipmentLabel ?? row.truckLabelSnapshot ?? 'Equipment'}. ${row.safeToOperate ? 'Safe to operate' : 'Not safe to operate'}. ${row.defectCount} defects.${row.archivedAt ? ' Archived.' : ''}${flagLabel ? ` ${flagLabel}.` : ''}`} onPress={() => router.push({ pathname: '/pti/report', params: { id: row.id } })}
      style={[
        styles.row,
        accessibilityLayout && styles.rowAccessibility,
        !isLast && { borderBottomColor: palette.line, borderBottomWidth: StyleSheet.hairlineWidth },
      ]}>
      <View style={styles.rowCopy}>
        <Text style={[styles.rowTitle, { color: palette.ink }]}>
          {row.type === 'PreTrip' ? 'Pre-trip' : 'Post-trip'} · {formatDateUTC(row.shiftDate)}{row.archivedAt ? ' · Archived' : ''}
        </Text>
        <Text style={[styles.rowDetail, { color: palette.muted }]}>
          {row.equipmentLabel ?? row.truckLabelSnapshot ?? 'Equipment'} ·{' '}
          {row.defectCount} defect{row.defectCount === 1 ? '' : 's'}
          {flagLabel ? ` · ${flagLabel}` : ''}
        </Text>
      </View>
      <View
        style={[
          styles.badge,
          { backgroundColor: row.safeToOperate ? palette.successSoft : palette.dangerSoft },
        ]}>
        <SymbolView
          name={row.safeToOperate ? 'checkmark.shield.fill' : 'exclamationmark.shield.fill'}
          tintColor={row.safeToOperate ? palette.success : palette.danger}
          size={14}
        />
        <Text
          style={[
            styles.badgeText,
            { color: row.safeToOperate ? palette.successInk : palette.dangerInk },
          ]}>
          {row.safeToOperate ? 'Safe' : 'Not safe'}
        </Text>
      </View>
    </FieldPressable>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: 10,
    paddingBottom: mobileLayout.bottomClearance,
    gap: mobileLayout.sectionGap,
  },
  countLine: { ...mobileTypography.meta },
  // Card sitting on the canvas: fill contrast does the work now, no hairline
  // outer border. The per-row divider below IS a hairline inside a grouped
  // list, so it stays.
  list: { borderRadius: mobileRadius.card, overflow: 'hidden' },
  row: {
    minHeight: 64,
    paddingHorizontal: 14,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  rowCopy: { flex: 1, minWidth: 0, gap: 3 },
  rowAccessibility: { flexDirection: 'column', alignItems: 'stretch' },
  rowTitle: { ...mobileTypography.rowTitle },
  rowDetail: { ...mobileTypography.meta },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: mobileRadius.pill,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  badgeText: { ...mobileTypography.micro },
});
