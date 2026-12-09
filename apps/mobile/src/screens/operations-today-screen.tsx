import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import { useRouter } from 'expo-router';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  ActionRow,
  FieldAlert,
  FieldPressable,
  FieldScreen,
  InstrumentLabel,
  LoadVehicleRow,
  ScreenIdentityHeader,
  SectionHeader,
  mobileLayout,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
  type MobilePalette,
} from '@/design';
import { formatLongLocalDate } from '@/domain/format';
import { todayModel } from '@/domain/today';
import { loadListRouteForRole, todayTitleForRole } from '@/navigation/role-navigation';
import { loadRoute, mobileRoutes } from '@/navigation/routes';
import { useApp } from '@/providers/app-provider';
import {
  accountantLedgerRows,
  focusCardModel,
  loadsSectionMeta,
  todayLoadRows,
  type LedgerRow,
} from './operations-today-contract';

type OverviewPalette = MobilePalette;

// "3-4 flat load rows (At risk first)" (spec §9) — replaces the four-cell
// stat strip. Four, so the section carries roughly the same amount of
// information the strip used to summarize numerically.
const LOAD_ROWS_LIMIT = 4;

export function OperationsTodayScreen() {
  const overview = useMobilePalette();
  const { fontScale } = useWindowDimensions();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  const router = useRouter();
  const { profile, loads, error } = useApp();
  const model = todayModel(profile.role, loads);
  const focus = focusCardModel(profile.role, model.action, loads);
  const ledgerRows =
    profile.role === 'accountant' ? accountantLedgerRows(model.metrics, loads) : [];

  const loadListRoute = mobileRoutes[loadListRouteForRole(profile.role)];

  const openFocus = () => {
    router.push(focus.loadId ? loadRoute(focus.loadId) : loadListRoute);
  };

  return (
    <FieldScreen contentContainerStyle={styles.content}>
      <ScreenIdentityHeader
        accessibilityLayout={accessibilityLayout}
        alignTop
        eyebrow={profile.organizationName}
        subtitle={formatLongLocalDate()}
        title={todayTitleForRole(profile.role)}
      />

      {error ? (
        <FieldAlert detail={error.message} title="Live data needs attention" />
      ) : null}

      <FocusInstrument
        eyebrow={focus.eyebrow}
        meta={focus.meta}
        onPress={openFocus}
        overview={overview}
        title={focus.title}
      />

      {ledgerRows.length > 0 ? (
        <View style={styles.section}>
          <SectionHeader accessibilityLayout={accessibilityLayout} title="Money" />
          {/* Two ledger rows, one hairline above the block — replaces the
              four-colour money strip (M-50). A label turns amber only when
              it is the ONE actionable-now figure; the amount never
              recolours. */}
          <View style={[styles.ledger, { borderTopColor: overview.line }]}>
            {ledgerRows.map((row) => (
              <LedgerRowView key={row.key} overview={overview} row={row} />
            ))}
          </View>
        </View>
      ) : null}

      <View style={styles.section}>
        <SectionHeader
          accessibilityLayout={accessibilityLayout}
          detail={loadsSectionMeta(loads.length)}
          title="Loads"
        />
        {loads.length ? (
          todayLoadRows(loads, LOAD_ROWS_LIMIT).map((load) => (
            <LoadVehicleRow
              accessibilityLayout={accessibilityLayout}
              key={load.id}
              load={load}
              money={load.grossRateCents}
              onOpen={(loadId) => router.push(loadRoute(loadId))}
              showDriver
            />
          ))
        ) : (
          <View style={styles.empty}>
            <SymbolView name="checkmark.circle.fill" tintColor={overview.success} size={24} />
            <Text
              maxFontSizeMultiplier={2}
              style={[styles.emptyText, { color: overview.muted }]}>
              No loads are visible in this scope.
            </Text>
          </View>
        )}
        {loads.length > 0 ? (
          <ActionRow
            isLast
            onPress={() =>
              router.push({ pathname: loadListRoute, params: { filter: 'All' } })
            }
            title="All loads"
          />
        ) : null}
      </View>
    </FieldScreen>
  );
}

/**
 * The Midnight focus card — ONE decision, and the whole card is the target
 * (trailing chevron, no internal button). It used to carry a hairline
 * divider and a fake "Open →" pill sitting inside an already-tappable card,
 * plus the load number twice (the overline AND the title) — three slots,
 * one fact repeated in two of them. `eyebrow` is now the REASON a human
 * would act, `title` is the decision plus the route, `meta` is the deciding
 * fact — the load number appears exactly once, in `title`.
 */
function FocusInstrument({
  eyebrow,
  meta,
  onPress,
  overview,
  title,
}: {
  eyebrow: string;
  meta: string;
  onPress: () => void;
  overview: OverviewPalette;
  title: string;
}) {
  return (
    <FieldPressable
      accessibilityRole="button"
      accessibilityLabel={`${eyebrow}. ${title}. ${meta}`}
      onPress={onPress}
      restColor={overview.instrument}
      style={styles.instrument}>
      <View style={styles.instrumentRow}>
        <View style={styles.instrumentCopy}>
          <InstrumentLabel>{eyebrow}</InstrumentLabel>
          <Text
            maxFontSizeMultiplier={1.6}
            numberOfLines={2}
            style={[mobileTypography.titleLarge, styles.instrumentTitle, { color: overview.instrumentInk }]}>
            {title}
          </Text>
          <Text
            maxFontSizeMultiplier={1.9}
            numberOfLines={2}
            style={[styles.instrumentMeta, { color: overview.instrumentDeepMuted }]}>
            {meta}
          </Text>
        </View>
        <SymbolView name="chevron.right" tintColor={overview.instrumentDeepMuted} size={17} />
      </View>
    </FieldPressable>
  );
}

/** One ledger row — label left, tabular amount right (the driver-earnings
 *  pattern, spec §2/§9). The label turns amber only when `row.warn` is
 *  true; the amount itself never recolours. */
function LedgerRowView({
  overview,
  row,
}: {
  overview: OverviewPalette;
  row: LedgerRow;
}) {
  return (
    <View style={styles.ledgerRow}>
      <Text
        maxFontSizeMultiplier={1.8}
        style={[styles.ledgerLabel, { color: row.warn ? overview.warning : overview.muted }]}>
        {row.label}
      </Text>
      <Text
        adjustsFontSizeToFit
        maxFontSizeMultiplier={1.7}
        minimumFontScale={0.72}
        numberOfLines={1}
        style={[styles.ledgerValue, { color: overview.ink }]}>
        {row.value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: 10,
    paddingBottom: mobileLayout.bottomClearance,
    gap: mobileLayout.sectionGap,
  },
  instrument: { borderRadius: mobileRadius.card, padding: 18 },
  instrumentRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  instrumentCopy: { flex: 1, minWidth: 0, gap: 6 },
  instrumentTitle: { letterSpacing: -0.3 },
  instrumentMeta: { ...mobileTypography.meta },
  section: { gap: 12 },
  // Two ledger rows, one hairline above the block — the driver-earnings
  // pattern (spec §2/§9). No per-row separator, no dividers between figures.
  ledger: {
    gap: 4,
    marginTop: 4,
    paddingTop: 13,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  ledgerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 4,
  },
  ledgerLabel: { ...mobileTypography.meta },
  ledgerValue: { ...mobileTypography.numeric },
  empty: { minHeight: 84, padding: 18, alignItems: 'center', justifyContent: 'center', gap: 8 },
  emptyText: { textAlign: 'center', ...mobileTypography.meta },
});
