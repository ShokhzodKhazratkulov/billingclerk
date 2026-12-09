import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import { z } from 'zod';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  ActionRow,
  FieldAlert,
  FieldScreen,
  StatusIndicator,
  mobileLayout,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import { formatDateUTC } from '@/domain/format';
import { apiRequest } from '@/lib/api';
import { useApp } from '@/providers/app-provider';

const defectSchema = z.object({
  id: z.string(),
  inspectionId: z.string(),
  inspectionType: z.enum(['PreTrip', 'PostTrip']),
  shiftDate: z.string(),
  driverName: z.string(),
  truckId: z.string().nullable(),
  trailerId: z.string().nullable(),
  truckLabelSnapshot: z.string().nullable(),
  trailerLabelSnapshot: z.string().nullable(),
  sectionKey: z.string(),
  itemKey: z.string(),
  severity: z.enum(['Minor', 'NeedsRepair', 'OutOfService']),
  status: z.enum(['Open', 'DeferredSafe']),
  note: z.string().nullable(),
  reportedAt: z.string(),
});
const defectsResponseSchema = z.object({ defects: z.array(defectSchema) });
const repairResponseSchema = z.object({ ok: z.literal(true), replayed: z.boolean() });
type Defect = z.infer<typeof defectSchema>;

const QUERY_KEY = ['pti-open-defects'] as const;

function demoDefects(): z.infer<typeof defectsResponseSchema> {
  return {
    defects: [
      {
        id: 'demo-defect-1',
        inspectionId: 'demo-inspection-1',
        inspectionType: 'PreTrip',
        shiftDate: '2026-08-12',
        driverName: 'Marcus Reed',
        truckId: 'demo-truck-101',
        trailerId: 'demo-trailer-7',
        truckLabelSnapshot: 'Truck 101',
        trailerLabelSnapshot: 'Trailer 7',
        sectionKey: 'brakes_air',
        itemKey: 'brake_hoses',
        severity: 'OutOfService',
        status: 'Open',
        note: 'Air leak at right rear brake hose.',
        reportedAt: '2026-08-12T12:00:00.000Z',
      },
    ],
  };
}

export function PtiDefectsScreen() {
  const palette = useMobilePalette();
  const { fontScale } = useWindowDimensions();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  const { isDemo, profile } = useApp();
  const queryClient = useQueryClient();
  const allowed = profile.role === 'owner' || profile.role === 'admin';
  const query = useQuery({
    queryKey: QUERY_KEY,
    enabled: allowed,
    queryFn: () =>
      isDemo
        ? Promise.resolve(demoDefects())
        : apiRequest('/api/mobile/v1/pti/defects', defectsResponseSchema),
  });
  const repair = useMutation({
    mutationFn: ({ defectId, resolutionNote }: { defectId: string; resolutionNote: string }) =>
      isDemo
        ? Promise.resolve({ ok: true as const, replayed: false })
        : apiRequest('/api/mobile/v1/pti/defects', repairResponseSchema, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ defectId, resolutionNote }),
          }),
    onSuccess: (_result, variables) => {
      queryClient.setQueryData<z.infer<typeof defectsResponseSchema>>(QUERY_KEY, (current) => ({
        defects: (current?.defects ?? []).filter((defect) => defect.id !== variables.defectId),
      }));
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });
  const defects = query.data?.defects ?? [];

  if (!allowed) {
    return (
      <FieldScreen contentContainerStyle={styles.content}>
        <FieldAlert
          detail="Only an owner or administrator can close safety defects."
          title="Access restricted"
          tone="danger"
        />
      </FieldScreen>
    );
  }

  const promptRepair = (defect: Defect) => {
    Alert.prompt(
      'Record completed repair',
      'Describe the repair or verification performed. This closes the defect, but out-of-service equipment must still be reactivated explicitly in Fleet.',
      [
        { style: 'cancel', text: 'Cancel' },
        {
          text: 'Mark repaired',
          onPress: (value?: string) => {
            const resolutionNote = value?.trim() ?? '';
            if (resolutionNote.length < 3) {
              Alert.alert('Repair details required', 'Enter at least three characters.');
              return;
            }
            repair.mutate({ defectId: defect.id, resolutionNote });
          },
        },
      ],
      'plain-text'
    );
  };

  return (
    <FieldScreen contentContainerStyle={styles.content}>
      {/* No header component (§1, M-46-style): the native header already
          says "Open PTI defects" — the old eyebrow ("PTI SAFETY") + title
          ("Open defects") + badge ("N open") named the same fact three
          times. One meta line is what is actually new information. The
          standing "Two-step safety release" banner is gone too — the SAME
          sentence already lives in the repair prompt below, said once, at
          the moment it is actually relevant, not on every visit forever. */}
      <Text maxFontSizeMultiplier={1.8} style={[styles.countLine, { color: palette.muted }]}>
        {defects.length} {defects.length === 1 ? 'open defect' : 'open defects'}
      </Text>
      {query.error ? (
        <FieldAlert
          detail="Reconnect and try again. No repair record was changed."
          title="Defects unavailable"
          tone="danger"
        />
      ) : null}
      {!query.isLoading && defects.length === 0 && !query.error ? (
        <View style={[styles.empty, { backgroundColor: palette.successSoft }]}>
          <SymbolView name="checkmark.shield.fill" tintColor={palette.success} size={28} />
          <Text maxFontSizeMultiplier={1.8} style={[styles.emptyTitle, { color: palette.ink }]}>No open PTI defects</Text>
        </View>
      ) : null}
      {/* Flat row set (E7), not one card with a filled status pill — the
          only filled pill left in the app. The defect name carries the
          weight (rowTitle); equipment/reporter/date drop to meta; severity
          is a `StatusIndicator` dot+word, coloured only for the genuine
          exception it names. */}
      <View style={styles.list}>
        {defects.map((defect, index) => (
          <View
            key={defect.id}
            style={[
              styles.item,
              index < defects.length - 1 && {
                borderBottomColor: palette.line,
                borderBottomWidth: StyleSheet.hairlineWidth,
              },
            ]}>
            <View style={[styles.itemTop, accessibilityLayout && styles.itemTopAccessibility]}>
              <View style={styles.itemCopy}>
                <Text maxFontSizeMultiplier={1.8} style={[styles.itemTitle, { color: palette.ink }]}>
                  {defect.itemKey.replaceAll('_', ' ')}
                </Text>
                <Text maxFontSizeMultiplier={1.8} style={[styles.itemMeta, { color: palette.muted }]}>
                  {defect.truckLabelSnapshot ?? 'Truck'}
                  {defect.trailerLabelSnapshot ? ` + ${defect.trailerLabelSnapshot}` : ''}
                  {' · '}
                  {defect.driverName} · {formatDateUTC(defect.shiftDate)}
                </Text>
                {defect.note ? (
                  <Text maxFontSizeMultiplier={1.8} style={[styles.itemMeta, { color: palette.muted }]}>
                    {defect.note}
                  </Text>
                ) : null}
              </View>
              <StatusIndicator
                label={defect.severity === 'OutOfService' ? 'Out of service' : 'Needs repair'}
                tone={defect.severity === 'OutOfService' ? 'danger' : 'warning'}
              />
            </View>
            <ActionRow
              accessibilityLabel="Record completed repair. Opens a repair-note prompt."
              disabled={repair.isPending}
              isLast
              onPress={() => promptRepair(defect)}
              title="Record completed repair"
            />
          </View>
        ))}
      </View>
    </FieldScreen>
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
  // Flat row set, no per-defect card fill/radius (E7) — hairline separators
  // between defects instead.
  list: { gap: 0 },
  item: { paddingVertical: 14, gap: 6 },
  itemTop: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 },
  itemTopAccessibility: { flexDirection: 'column' },
  itemCopy: { flex: 1, minWidth: 0, gap: 3 },
  itemTitle: { ...mobileTypography.rowTitle, textTransform: 'capitalize' },
  itemMeta: { ...mobileTypography.meta },
  empty: { borderRadius: mobileRadius.card, padding: 20, gap: 8, alignItems: 'flex-start' },
  emptyTitle: { ...mobileTypography.cardTitle },
});
