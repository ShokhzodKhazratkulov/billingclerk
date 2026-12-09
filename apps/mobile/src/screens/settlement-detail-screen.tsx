import { useQuery } from '@tanstack/react-query';
import { usePullToRefresh } from '@/lib/use-pull-to-refresh';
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
  FieldAction,
  FieldAlert,
  FieldScreen,
  SectionHeader,
  StatusIndicator,
  mobileLayout,
  mobileSpacing,
  mobileTypography,
  useMobilePalette,
  type MobilePalette,
} from '@/design';
import { cents, formatDateUTC, formatMoneyExact } from '@/domain/format';
import {
  fetchLatestSettlement,
  latestSettlementQueryKey,
} from '@/lib/settlements';
import type { LatestSettlementStatement } from '@/lib/schemas';
import { useApp } from '@/providers/app-provider';
import {
  driverEarningsFixtureFor,
  driverEarningsStatusTone,
} from './driver-earnings-contract';
import {
  settlementDirectLoadRows,
  settlementPaySummaryRows,
  settlementTripRows,
  type PaySummaryRow,
} from './settlement-detail-contract';

type Palette = MobilePalette;

function LedgerRow({
  isLast,
  metaLines,
  muted = false,
  title,
  trailing,
  trailingSub,
}: {
  isLast: boolean;
  metaLines: string[];
  muted?: boolean;
  title: string;
  trailing: string;
  trailingSub?: string;
}) {
  const colors = useMobilePalette();
  return (
    <View
      style={[
        styles.ledgerRow,
        !isLast && { borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth },
      ]}>
      <View style={styles.ledgerCopy}>
        <Text
          maxFontSizeMultiplier={1.8}
          style={[
            mobileTypography.bodyStrong,
            { color: muted ? colors.muted : colors.ink },
            muted && styles.waived,
          ]}>
          {title}
        </Text>
        {metaLines.filter(Boolean).map((line) => (
          <Text key={line} maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
            {line}
          </Text>
        ))}
      </View>
      <View style={styles.ledgerMoneyStack}>
        <Text
          maxFontSizeMultiplier={1.7}
          style={[
            mobileTypography.cardTitle,
            styles.tabular,
            { color: muted ? colors.muted : colors.ink },
            muted && styles.waived,
          ]}>
          {trailing}
        </Text>
        {trailingSub ? (
          <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
            {trailingSub}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function PaySummaryLine({ isLast, row }: { isLast: boolean; row: PaySummaryRow }) {
  const colors = useMobilePalette();
  const formatted = formatMoneyExact(row.amountCents);
  const text = row.debit ? `−${formatted}` : formatted;
  return (
    <>
      {row.dividerBefore ? (
        <View style={[styles.divider, { backgroundColor: colors.line }]} />
      ) : null}
      <View
        style={[
          styles.moneyRow,
          !isLast && !row.dividerBefore && { borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth },
        ]}>
        <Text
          maxFontSizeMultiplier={1.8}
          style={[
            row.strong ? mobileTypography.cardTitle : mobileTypography.body,
            { color: row.strong ? colors.ink : colors.muted },
          ]}>
          {row.label}
        </Text>
        <Text
          maxFontSizeMultiplier={1.7}
          style={[
            row.strong ? mobileTypography.numeric : mobileTypography.bodyStrong,
            styles.tabular,
            { color: colors.ink },
          ]}>
          {text}
        </Text>
      </View>
    </>
  );
}

function StatementContent({
  accessibilityLayout,
  colors,
  statement,
}: {
  accessibilityLayout: boolean;
  colors: Palette;
  statement: LatestSettlementStatement;
}) {
  const money = statement.moneySummary;
  const tone = driverEarningsStatusTone(statement.status);
  const paySummaryRows = settlementPaySummaryRows(statement);
  const tripRows = settlementTripRows(statement);
  const directLoadRows = settlementDirectLoadRows(statement);

  return (
    <>
      <View style={styles.hero}>
        <Text maxFontSizeMultiplier={1.7} style={[mobileTypography.overline, { color: colors.faint }]}>
          NET PAYOUT
        </Text>
        <Text
          adjustsFontSizeToFit
          maxFontSizeMultiplier={1.4}
          numberOfLines={1}
          style={[mobileTypography.heroValue, { color: colors.ink }]}>
          {formatMoneyExact(cents(money.payoutCents))}
        </Text>
        <View style={styles.heroMetaRow}>
          <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.bodyStrong, { color: colors.muted }]}>
            {statement.meta.workPeriodLabel}
          </Text>
          <StatusIndicator label={statement.status} tone={tone} />
        </View>
        <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
          {statement.meta.statementNumber === null
            ? 'Finalized statement'
            : `Statement ${statement.meta.statementNumber}`}
          {statement.meta.payrollId ? ` · Payroll ${statement.meta.payrollId}` : ''}
        </Text>
      </View>

      <View style={styles.section}>
        <SectionHeader
          accessibilityLayout={accessibilityLayout}
          detail={`${statement.meta.totalTrips} ${
            statement.meta.totalTrips === 1 ? 'trip' : 'trips'
          } · ${statement.trips.length} direct ${
            statement.trips.length === 1 ? 'load' : 'loads'
          }`}
          title="Pay summary"
        />
        <View>
          {paySummaryRows.map((row, index) => (
            <PaySummaryLine isLast={index === paySummaryRows.length - 1} key={row.id} row={row} />
          ))}
        </View>
      </View>

      {tripRows.length > 0 ? (
        <View style={styles.section}>
          <SectionHeader accessibilityLayout={accessibilityLayout} detail="Frozen pay records" title="Trips" />
          <View>
            {tripRows.map((row, index) => (
              <LedgerRow
                isLast={index === tripRows.length - 1}
                key={row.id}
                metaLines={[row.meta]}
                title={row.title}
                trailing={formatMoneyExact(row.earningCents)}
              />
            ))}
          </View>
        </View>
      ) : null}

      {directLoadRows.length > 0 ? (
        <View style={styles.section}>
          <SectionHeader
            accessibilityLayout={accessibilityLayout}
            detail={statement.meta.milesCoverageLabel}
            title="Direct loads"
          />
          <View>
            {directLoadRows.map((row, index) => (
              <LedgerRow
                isLast={index === directLoadRows.length - 1}
                key={row.id}
                metaLines={[row.route, formatDateUTC(row.deliveryDate, 'Delivery date unavailable')]}
                title={row.title}
                trailing={formatMoneyExact(row.netCents)}
              />
            ))}
          </View>
        </View>
      ) : null}

      {statement.deductions.length > 0 ? (
        <View style={styles.section}>
          <SectionHeader accessibilityLayout={accessibilityLayout} detail="Statement-specific draws" title="Deductions" />
          <View>
            {statement.deductions.map((line, index) => (
              <LedgerRow
                isLast={index === statement.deductions.length - 1}
                key={`${line.label}-${index}`}
                metaLines={[
                  [line.typeLabel, line.splitLabel].filter((v): v is string => v !== null).join(' · ') ||
                    'Settlement deduction',
                ]}
                title={line.label}
                trailing={`−${formatMoneyExact(cents(line.thisStatementCents))}`}
              />
            ))}
          </View>
        </View>
      ) : null}

      {statement.recurring.length > 0 ? (
        <View style={styles.section}>
          <SectionHeader accessibilityLayout={accessibilityLayout} title="Recurring charges" />
          <View>
            {statement.recurring.map((line, index) => (
              <LedgerRow
                isLast={index === statement.recurring.length - 1}
                key={`${line.label}-${index}`}
                metaLines={[
                  line.waived
                    ? `Waived${line.waivedReason ? ` · ${line.waivedReason}` : ''}`
                    : line.decompositionLabel,
                ]}
                muted={line.waived}
                title={line.label}
                trailing={`−${formatMoneyExact(cents(line.appliedAmountCents))}`}
              />
            ))}
          </View>
        </View>
      ) : null}

      {statement.codCollected.length > 0 ? (
        <View style={styles.section}>
          <SectionHeader accessibilityLayout={accessibilityLayout} detail={statement.codPolicyLabel} title="COD collected" />
          <View>
            {statement.codCollected.map((line, index) => (
              <LedgerRow
                isLast={index === statement.codCollected.length - 1}
                key={line.loadId}
                metaLines={[line.policyLabel]}
                title={line.loadNumber ?? 'Load'}
                trailing={`−${formatMoneyExact(cents(line.amountCents))}`}
              />
            ))}
          </View>
        </View>
      ) : null}
    </>
  );
}

export function SettlementDetailScreen() {
  const colors = useMobilePalette();
  const { authenticationKey, isDemo, profile } = useApp();
  const { fontScale } = useWindowDimensions();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;
  const query = useQuery({
    queryKey: latestSettlementQueryKey(authenticationKey),
    queryFn: fetchLatestSettlement,
    enabled: !isDemo && authenticationKey !== null,
  });
  const pull = usePullToRefresh(query.refetch);

  // The demo fixture is the SAME one driver-earnings-screen renders — a
  // driver opening "Open statement" in demo mode now sees the statement it
  // promised, instead of a wall telling them statements need a real account.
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
      {isDemo && !fixture ? (
        <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
          Live statements require a driver account.
        </Text>
      ) : !fixture && query.isPending ? (
        <View style={styles.loadingRow}>
          <ActivityIndicator color={colors.action} />
          <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
            Loading statement…
          </Text>
        </View>
      ) : !fixture && query.isError ? (
        <View style={styles.section}>
          <FieldAlert detail="The finalized settlement could not be loaded." title="Statement unavailable" tone="danger" />
          <FieldAction label="Retry statement" onPress={() => void query.refetch()} />
        </View>
      ) : statement ? (
        <StatementContent accessibilityLayout={accessibilityLayout} colors={colors} statement={statement} />
      ) : (
        <View style={styles.section}>
          <Text maxFontSizeMultiplier={1.7} style={[mobileTypography.cardTitle, { color: colors.ink }]}>
            No finalized statement yet
          </Text>
          <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
            Pull to refresh after payroll posts your first statement.
          </Text>
        </View>
      )}
    </FieldScreen>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: mobileLayout.screenGutter,
    gap: mobileLayout.sectionGap,
    paddingBottom: mobileLayout.bottomClearance,
  },
  section: { gap: mobileSpacing[2] },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: mobileSpacing[3] },
  hero: { gap: mobileSpacing[2] },
  heroMetaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: mobileSpacing[3] },
  moneyRow: {
    minHeight: 34,
    paddingVertical: mobileSpacing[2],
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: mobileSpacing[3],
  },
  divider: { height: StyleSheet.hairlineWidth, marginVertical: mobileSpacing[1] },
  tabular: { fontVariant: ['tabular-nums'] },
  ledgerRow: {
    paddingVertical: mobileSpacing[3],
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: mobileSpacing[3],
  },
  ledgerCopy: { flex: 1, minWidth: 0, gap: mobileSpacing[1] },
  ledgerMoneyStack: { alignItems: 'flex-end', gap: mobileSpacing[1] },
  waived: { textDecorationLine: 'line-through' },
});
