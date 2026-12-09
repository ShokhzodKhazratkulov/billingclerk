import { useQuery } from '@tanstack/react-query';
import { usePullToRefresh } from '@/lib/use-pull-to-refresh';
import { useRouter } from 'expo-router';
import {
  ActivityIndicator,
  RefreshControl,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import {
  ACCESSIBILITY_LAYOUT_SCALE,
  ActionRow,
  FieldAction,
  FieldAlert,
  FieldScreen,
  ScreenIdentityHeader,
  SectionHeader,
  StatusIndicator,
  mobileLayout,
  mobileSpacing,
  mobileTypography,
  useMobilePalette,
  type MobilePalette,
} from '@/design';
import { cents, formatMoneyExact } from '@/domain/format';
import { ROLE_TAB_LABELS } from '@/domain/roles';
import {
  fetchLatestSettlement,
  latestSettlementQueryKey,
} from '@/lib/settlements';
import type { LatestSettlementStatement } from '@/lib/schemas';
import { expensesRoute, latestSettlementRoute } from '@/navigation/routes';
import { useApp } from '@/providers/app-provider';
import {
  driverEarningsFixtureFor,
  driverEarningsLineItems,
  driverEarningsReconciliationLines,
  driverEarningsStatusTone,
  driverEarningsTruncationLabel,
} from './driver-earnings-contract';

type EarningsPalette = MobilePalette;

export function DriverEarningsScreen() {
  const colors = useMobilePalette();
  const router = useRouter();
  const { authenticationKey, isDemo, profile } = useApp();
  const { fontScale } = useWindowDimensions();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  const query = useQuery({
    queryKey: latestSettlementQueryKey(authenticationKey),
    queryFn: fetchLatestSettlement,
    enabled: !isDemo && authenticationKey !== null,
  });
  const pull = usePullToRefresh(query.refetch);

  // The demo fixture is the ONLY thing this screen adds to `isDemo` beyond
  // the existing `enabled: !isDemo` gate on the live query above — the query
  // itself, and every non-demo render path below, are untouched.
  // `driverEarningsFixtureFor` is what actually decides reachability
  // (`driver-earnings-contract.test.ts` pins isDemo=false as unreachable).
  const fixture = driverEarningsFixtureFor(isDemo, profile.role);
  const statement = fixture ?? query.data?.statement ?? null;

  return (
    <FieldScreen
      contentContainerStyle={styles.content}
      refreshControl={
        !isDemo ? (
          <RefreshControl
            refreshing={pull.refreshing}
            tintColor={colors.action}
            onRefresh={pull.onRefresh}
          />
        ) : undefined
      }>
      <ScreenIdentityHeader
        accessibilityLayout={accessibilityLayout}
        eyebrow={profile.organizationName}
        subtitle={statement ? statement.meta.workPeriodLabel : undefined}
        title={ROLE_TAB_LABELS[profile.role].money}
      />

      {isDemo && !fixture ? (
        <FieldAlert
          detail="Sign in with a linked driver account to read settlement records."
          title="Live statements are unavailable in demo mode"
          tone="warning"
        />
      ) : !fixture && query.isPending ? (
        <View style={styles.loadingRow}>
          <ActivityIndicator color={colors.action} />
          <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
            Loading your latest statement…
          </Text>
        </View>
      ) : !fixture && query.isError ? (
        <View style={styles.section}>
          <FieldAlert
            detail="The latest finalized settlement could not be loaded."
            title="Statement unavailable"
            tone="danger"
          />
          <FieldAction label="Retry statement" onPress={() => void query.refetch()} />
        </View>
      ) : statement ? (
        <StatementLead
          accessibilityLayout={accessibilityLayout}
          colors={colors}
          statement={statement}
        />
      ) : (
        <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
          No statement yet.
        </Text>
      )}

      <View>
        {statement ? (
          <ActionRow
            detail={`${statement.meta.totalTrips} ${
              statement.meta.totalTrips === 1 ? 'trip' : 'trips'
            } · line-by-line settlement detail`}
            isLast={false}
            onPress={() => router.push(latestSettlementRoute())}
            title="Open statement"
          />
        ) : null}
        <ActionRow
          detail="Fuel, tolls, and other claims"
          isLast
          onPress={() => router.push(expensesRoute())}
          title="Expenses"
        />
      </View>
    </FieldScreen>
  );
}

/**
 * The statement lead: the payout is the typographic hero — no card wrap, the
 * numeral IS the surface (money law: zero status colour on the dollar amount
 * itself). Period + status sit on ONE muted line under it, status carried
 * entirely by `StatusIndicator`'s dot + word.
 *
 * FIXED (Phase 2 fix round, F1(b)/F2): the hero and the trip rows are
 * different sides of the same ledger — the hero is NET pay, the rows are
 * each trip's driver-share NET pay — and drawing them with nothing tying
 * them together made the hero read as a lie about what the rows summed to.
 * A `TRIP PAY` overline now frames the rows for what they are, an (optional)
 * truncation marker owns up to any rows the 3-row cap hid, and the
 * reconciling line-set below walks `Trip pay → Deductions →
 * [Prior balance] → Net payout → [Carried forward]` back to the exact hero
 * value — every number here is `driverEarningsReconciliationLines`'s
 * decision, not a display-only guess (C-2).
 *
 * FIXED (panel round-2, P1): `Trip pay` used to render `loadGrossCents` —
 * what the BROKER paid, never a driver-facing number on this screen — while
 * the rows underneath already rendered each trip's driver-share `netCents`.
 * `Trip pay` now renders `earningCents`, the SAME driver-share total the
 * rows sum to (`src/lib/statement.ts:380,408`), so the overline, the rows,
 * and this reconciling line all describe the driver's own pay, never the
 * broker's gross.
 */
function StatementLead({
  accessibilityLayout,
  colors,
  statement,
}: {
  accessibilityLayout: boolean;
  colors: EarningsPalette;
  statement: LatestSettlementStatement;
}) {
  const lineItems = driverEarningsLineItems(statement);
  const truncationLabel = driverEarningsTruncationLabel(statement);
  const reconciliationLines = driverEarningsReconciliationLines(statement);
  const tone = driverEarningsStatusTone(statement.status);

  return (
    <View style={styles.lead}>
      <View style={styles.hero}>
        <Text
          adjustsFontSizeToFit
          maxFontSizeMultiplier={1.4}
          numberOfLines={1}
          style={[styles.heroValue, { color: colors.ink }]}>
          {formatMoneyExact(cents(statement.moneySummary.payoutCents))}
        </Text>
        {/* The period already renders once, as the header's own meta line
            (ScreenIdentityHeader `subtitle` above) — repeating
            `workPeriodLabel` here duplicated that one muted line. Status is
            the only information this row adds. */}
        <View style={styles.heroMetaRow}>
          <StatusIndicator appearance="dot" label={statement.status} tone={tone} />
        </View>
      </View>

      {lineItems.length ? (
        <View style={styles.tripPayBlock}>
          {/* B2-5: "EARNINGS" used `overline` (uppercase) as a section
              title while "Open statement"/"Expenses" below are sentence
              case — the org eyebrow above is this screen's only overline.
              `SectionHeader` is the same sentence-case title every other
              section on this screen (and app) uses. */}
          <SectionHeader accessibilityLayout={accessibilityLayout} title="Earnings" />
          <View>
            {lineItems.map((row, index) => (
              <View
                key={row.id}
                style={[
                  styles.lineRow,
                  index < lineItems.length - 1 && {
                    borderBottomColor: colors.line,
                    borderBottomWidth: StyleSheet.hairlineWidth,
                  },
                ]}>
                <Text
                  maxFontSizeMultiplier={1.8}
                  numberOfLines={1}
                  style={[styles.lineLabel, { color: colors.muted }]}>
                  {row.label}
                </Text>
                <Text
                  adjustsFontSizeToFit
                  maxFontSizeMultiplier={1.6}
                  minimumFontScale={0.72}
                  numberOfLines={1}
                  style={[styles.lineValue, { color: colors.ink }]}>
                  {formatMoneyExact(cents(row.amountCents))}
                </Text>
              </View>
            ))}
          </View>

          {truncationLabel ? (
            <Text maxFontSizeMultiplier={1.9} style={[styles.truncationLabel, { color: colors.muted }]}>
              {truncationLabel}
            </Text>
          ) : null}

          <View style={[styles.reconcileBlock, { borderTopColor: colors.line }]}>
            {reconciliationLines.map((line) => (
              <View key={line.id} style={styles.reconcileRow}>
                <Text maxFontSizeMultiplier={1.8} style={[styles.reconcileLabel, { color: colors.muted }]}>
                  {line.label}
                </Text>
                <Text maxFontSizeMultiplier={1.7} style={[styles.reconcileValue, { color: colors.ink }]}>
                  {line.negative ? '−' : ''}
                  {formatMoneyExact(cents(line.amountCents))}
                </Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: mobileLayout.screenGutter,
    paddingBottom: mobileLayout.bottomClearance,
    gap: mobileLayout.sectionGap,
  },
  section: { gap: mobileSpacing[3] },
  loadingRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: mobileSpacing[3],
  },
  lead: { gap: mobileSpacing[5] },
  hero: { gap: mobileSpacing[2] },
  heroValue: { ...mobileTypography.heroValue },
  heroMetaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: mobileSpacing[3],
  },
  lineRow: {
    minHeight: 44,
    paddingVertical: mobileSpacing[3],
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: mobileSpacing[3],
  },
  lineLabel: { flex: 1, minWidth: 0, ...mobileTypography.meta },
  lineValue: { ...mobileTypography.numeric },
  tripPayBlock: { gap: mobileSpacing[2] },
  truncationLabel: { ...mobileTypography.meta, paddingTop: mobileSpacing[1] },
  reconcileBlock: {
    gap: mobileSpacing[1],
    marginTop: mobileSpacing[2],
    paddingTop: mobileSpacing[3],
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  reconcileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: mobileSpacing[3],
    paddingVertical: mobileSpacing[1],
  },
  reconcileLabel: { ...mobileTypography.meta },
  reconcileValue: { ...mobileTypography.numeric },
});
