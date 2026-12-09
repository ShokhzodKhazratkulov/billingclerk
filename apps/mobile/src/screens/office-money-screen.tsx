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
  FieldPressable,
  FieldScreen,
  ScreenIdentityHeader,
  SectionHeader,
  StatusIndicator,
  mobileLayout,
  mobileSpacing,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import { EmptyState } from '@/design/empty-state';
import { cents, formatMoneyExact, formatDateUTC } from '@/domain/format';
import { ROLE_TAB_LABELS } from '@/domain/roles';
import { fetchFinanceSummary, financeSummaryQueryKey } from '@/lib/finance';
import type { MobileReceivableRow } from '@/lib/finance-schemas';
import { expensesRoute } from '@/navigation/routes';
import { useApp } from '@/providers/app-provider';
import {
  officeMoneyMeta,
  oldestOverdue,
  receivableStatusTone,
} from './office-money-contract';

/**
 * The office money surface.
 *
 * Every figure here is COPIED from the server's finance summary. An earlier
 * version summed `loads` on the client, which silently reported whatever subset
 * the phone happened to have cached as if it were the whole book, and showed a
 * hardcoded "overdue" row that named a customer at random. Both are the same
 * defect in different clothes: money the server never stated.
 */
export function OfficeMoneyScreen() {
  const colors = useMobilePalette();
  const router = useRouter();
  const { authenticationKey, isDemo, profile } = useApp();
  const { fontScale } = useWindowDimensions();
  const accessibilityLayout = fontScale >= ACCESSIBILITY_LAYOUT_SCALE;

  const query = useQuery({
    queryKey: financeSummaryQueryKey(authenticationKey),
    queryFn: fetchFinanceSummary,
    enabled: !isDemo && authenticationKey !== null,
  });
  const pull = usePullToRefresh(query.refetch);

  const summary = query.data?.summary ?? null;
  const receivables = query.data?.receivables ?? [];
  const worstOverdue = oldestOverdue(receivables);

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
        // A demo workspace has no ledger to summarize, but that is not a
        // reason for the header to be the only tab meta line with nothing on
        // it — "Nothing outstanding" is true of a demo book the same way it
        // is true of a real one with a clean book (`officeMoneyMeta`).
        subtitle={isDemo ? 'Nothing outstanding' : officeMoneyMeta(summary)}
        title={ROLE_TAB_LABELS[profile.role].money}
      />

      {isDemo ? (
        <>
          <View>
            <ActionRow
              detail="Driver claims awaiting a decision"
              isLast
              onPress={() => router.push(expensesRoute())}
              title="Expenses"
            />
          </View>
          <EmptyState
            detail="Nothing outstanding in this workspace."
            title="No receivables"
          />
        </>
      ) : query.isPending ? (
        <View style={styles.loadingRow}>
          <ActivityIndicator color={colors.action} />
          <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.meta, { color: colors.muted }]}>
            Loading receivables…
          </Text>
        </View>
      ) : query.isError ? (
        <View style={styles.section}>
          <FieldAlert
            detail="The finance summary could not be loaded."
            title="Receivables unavailable"
            tone="danger"
          />
          <FieldAction label="Retry receivables" onPress={() => void query.refetch()} />
        </View>
      ) : summary ? (
        <>
          <View style={styles.hero}>
            <Text maxFontSizeMultiplier={1.7} style={[mobileTypography.overline, { color: colors.faint }]}>
              OPEN RECEIVABLES
            </Text>
            <Text
              adjustsFontSizeToFit
              maxFontSizeMultiplier={1.4}
              numberOfLines={1}
              style={[mobileTypography.heroValue, { color: colors.ink }]}>
              {formatMoneyExact(cents(summary.openReceivableCents))}
            </Text>
            <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.meta, { color: colors.muted }]}>
              {summary.openCount} open
              {summary.overdueCents > 0 ? (
                <Text maxFontSizeMultiplier={1.8} style={{ color: colors.warningInk }}>
                  {' '}
                  · {formatMoneyExact(cents(summary.overdueCents))} overdue across{' '}
                  {summary.overdueCount}
                </Text>
              ) : null}
            </Text>
            {summary.truncated ? (
              // C-2: a window presented as the whole book is a lie about money.
              <Text
                maxFontSizeMultiplier={1.8}
                style={[mobileTypography.meta, { color: colors.warningInk }]}>
                Showing the first {receivables.length} receivables — totals
                describe this window, not the full book.
              </Text>
            ) : null}
          </View>

          <View style={styles.secondaryStat}>
            {/* Composition rebuild follow-up (WP-6): this was a second
                uppercase overline on a screen that already carries one over
                the hero ("OPEN RECEIVABLES") — COMPOSITION_SPEC §4 allows
                one. `sectionTitle` (sentence case) is the role the spec
                names for an in-body section header, the same treatment
                inspection-step-content.tsx uses. */}
            <Text maxFontSizeMultiplier={1.6} style={[mobileTypography.sectionTitle, { color: colors.ink }]}>
              Collected this month
            </Text>
            <Text
              maxFontSizeMultiplier={1.4}
              style={[mobileTypography.numeric, { color: colors.ink }]}>
              {formatMoneyExact(cents(summary.paidThisPeriodCents))}
            </Text>
          </View>

          <View>
            <ActionRow
              detail="Driver claims awaiting a decision"
              isLast
              onPress={() => router.push(expensesRoute())}
              title="Expenses"
            />
          </View>

          {worstOverdue ? (
            <View style={styles.section}>
              <SectionHeader accessibilityLayout={accessibilityLayout} title="Oldest overdue" />
              <ReceivableRow row={worstOverdue} />
            </View>
          ) : null}

          <View style={styles.section}>
            <SectionHeader
              accessibilityLayout={accessibilityLayout}
              detail={`${receivables.length} shown · soonest due first`}
              title="Receivables"
            />
            {receivables.length === 0 ? (
              <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.meta, { color: colors.muted }]}>
                Nothing outstanding.
              </Text>
            ) : (
              <View>
                {receivables.map((row, index) => (
                  <ReceivableRow
                    isLast={index === receivables.length - 1}
                    key={row.loadId}
                    row={row}
                  />
                ))}
              </View>
            )}
          </View>
        </>
      ) : null}
    </FieldScreen>
  );
}

function ReceivableRow({
  isLast = true,
  row,
}: {
  isLast?: boolean;
  row: MobileReceivableRow;
}) {
  const colors = useMobilePalette();
  const router = useRouter();
  const overdue = (row.daysOverdue ?? 0) > 0;

  return (
    <FieldPressable
      accessibilityRole="button"
      accessibilityLabel={`${row.loadNumber ?? 'Load'}, ${row.customerName ?? 'customer'}`}
      onPress={() =>
        router.push({
          pathname: '/finance/[loadId]',
          params: { loadId: row.loadId },
        })
      }
      pressedColor={colors.surfaceMuted}
      style={[
        styles.row,
        !isLast && { borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth },
      ]}>
      <View style={styles.rowCopy}>
        <View style={styles.rowTitleRow}>
          <Text maxFontSizeMultiplier={1.6} style={[mobileTypography.rowTitle, { color: colors.ink }]}>
            {row.loadNumber ?? 'Load'}
          </Text>
          <StatusIndicator label={row.state} tone={receivableStatusTone(row.state)} />
        </View>
        <Text
          maxFontSizeMultiplier={1.8}
          numberOfLines={1}
          style={[mobileTypography.meta, { color: colors.muted }]}>
          {row.customerName ?? 'No customer'} · {formatDateUTC(row.dueDay, 'No due date')}
          {overdue ? (
            <Text maxFontSizeMultiplier={1.8} style={{ color: colors.warningInk }}> · {row.daysOverdue}d overdue</Text>
          ) : null}
        </Text>
      </View>
      <Text maxFontSizeMultiplier={1.6} style={[mobileTypography.numeric, { color: colors.ink }]}>
        {formatMoneyExact(cents(row.grossCents))}
      </Text>
    </FieldPressable>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: mobileLayout.screenGutter,
    gap: mobileLayout.sectionGap,
    paddingBottom: mobileLayout.bottomClearance,
  },
  section: { gap: mobileSpacing[3] },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: mobileSpacing[3] },
  hero: { gap: mobileSpacing[2] },
  secondaryStat: { gap: mobileSpacing[1] },
  row: {
    minHeight: mobileLayout.minimumTouchTarget + 20,
    paddingVertical: mobileSpacing[3],
    flexDirection: 'row',
    alignItems: 'center',
    gap: mobileSpacing[3],
  },
  rowCopy: { flex: 1, minWidth: 0, gap: 3 },
  rowTitleRow: { flexDirection: 'row', alignItems: 'center', gap: mobileSpacing[2] },
});
