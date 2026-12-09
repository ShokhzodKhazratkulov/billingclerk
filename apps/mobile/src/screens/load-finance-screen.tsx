import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { usePullToRefresh } from '@/lib/use-pull-to-refresh';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  ActionRow,
  FieldAction,
  FieldAlert,
  FieldScreen,
  StatusIndicator,
  mobileLayout,
  mobileSpacing,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import { cents, formatMoneyExact } from '@/domain/format';
import {
  fetchLoadFinance,
  financeSummaryQueryKey,
  loadFinanceQueryKey,
  markLoadPaid,
  moneyWriteFailureMessage,
} from '@/lib/finance';
import { codReportRoute } from '@/navigation/routes';
import { useApp } from '@/providers/app-provider';
import {
  MARK_PAID_BLOCKED_LABEL,
  loadFinanceDetailRows,
  loadFinanceStatusLabel,
  loadFinanceStatusTone,
  type LoadFinanceDetailRow,
} from './load-finance-contract';

/**
 * A stable idempotency key for ONE mark-paid intent.
 *
 * Minted once when the screen opens and reused for every retry, which is the
 * whole point: a phone that retries on a flaky network must send the SAME
 * requestId so the server replays instead of booking a second payment.
 */
function newRequestId(loadId: string): string {
  const entropy = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `mp-${loadId.slice(0, 12)}-${entropy}`;
}

export function LoadFinanceScreen({ loadId }: { loadId: string }) {
  const colors = useMobilePalette();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { authenticationKey, isDemo } = useApp();
  const [requestId] = useState(() => newRequestId(loadId));

  const query = useQuery({
    queryKey: loadFinanceQueryKey(authenticationKey, loadId),
    queryFn: () => fetchLoadFinance(loadId),
    enabled: !isDemo && authenticationKey !== null,
  });
  const pull = usePullToRefresh(query.refetch);

  const finance = query.data?.finance ?? null;

  const markPaid = useMutation({
    mutationFn: () => {
      if (!finance) throw new Error('Finance detail is not loaded yet.');
      if (finance.grossCents === null) {
        throw new Error('Gross revenue is not recorded for this load.');
      }
      return markLoadPaid({
        loadId,
        requestId,
        // The MEASURED amount. Defaulting to the gross is deliberate here and
        // shown to the operator before they confirm — a short-pay is corrected
        // on the web capture step, which has the evidence to hand.
        amountCents: finance.grossCents,
      });
    },
    onError: (error: Error) => {
      Alert.alert('Payment not recorded', moneyWriteFailureMessage(error));
    },
    // C-4: a money mutation invalidates every key that shows this money, not
    // just the screen that issued it — and on SETTLED, not success: a write
    // whose response was lost (the 12s deadline manufactures exactly this)
    // still hit the ledger, and an alert saying "not recorded" over a card
    // still showing the load unpaid would be the screen lying twice. The
    // stable requestId makes the re-tap a safe replay either way.
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: loadFinanceQueryKey(authenticationKey, loadId),
      });
      void queryClient.invalidateQueries({
        queryKey: financeSummaryQueryKey(authenticationKey),
      });
    },
  });

  const confirmMarkPaid = () => {
    if (!finance || finance.grossCents === null) return;
    Alert.alert(
      'Record payment?',
      `Mark ${finance.loadNumber ?? 'this load'} paid for ${formatMoneyExact(
        cents(finance.grossCents)
      )}. This writes to the company ledger.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Record payment', onPress: () => markPaid.mutate() },
      ]
    );
  };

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
      {isDemo ? (
        <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.meta, { color: colors.muted }]}>
          Live finances are unavailable in demo mode.
        </Text>
      ) : query.isPending ? (
        <View style={styles.loadingRow}>
          <ActivityIndicator color={colors.action} />
          <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.meta, { color: colors.muted }]}>
            Loading load finances…
          </Text>
        </View>
      ) : query.isError ? (
        <View style={styles.section}>
          <FieldAlert
            detail="This load's finances could not be loaded."
            title="Finances unavailable"
            tone="danger"
          />
          <FieldAction label="Retry" onPress={() => void query.refetch()} />
        </View>
      ) : finance ? (
        <>
          <View style={styles.identity}>
            <Text maxFontSizeMultiplier={1.6} style={[mobileTypography.title, { color: colors.ink }]}>
              {finance.loadNumber ?? 'Load'}
            </Text>
            <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.meta, { color: colors.muted }]}>
              {finance.customerName ?? 'No customer'}
            </Text>
          </View>

          <View style={styles.hero}>
            <Text
              adjustsFontSizeToFit
              maxFontSizeMultiplier={1.4}
              numberOfLines={1}
              style={[mobileTypography.heroValue, { color: colors.ink }]}>
              {formatMoneyExact(finance.grossCents === null ? null : cents(finance.grossCents))}
            </Text>
            <View style={styles.heroMetaRow}>
              <StatusIndicator
                label={loadFinanceStatusLabel(finance)}
                tone={loadFinanceStatusTone(finance)}
              />
              {finance.invoiceNumber ? (
                <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.meta, { color: colors.muted }]}>
                  Invoice {finance.invoiceNumber}
                </Text>
              ) : null}
            </View>
          </View>

          <View style={styles.section}>
            {loadFinanceDetailRows(finance).map((row, index, rows) => (
              <DetailRow isLast={index === rows.length - 1} key={row.id} row={row} />
            ))}
          </View>

          {finance.isCod ? (
            <View>
              <ActionRow
                detail="Record the cash collected at delivery for office review."
                isLast
                onPress={() => router.push(codReportRoute(loadId))}
                title="Report COD"
              />
            </View>
          ) : null}

          <View style={styles.section}>
            {finance.canMarkPaid ? (
              <FieldAction
                disabled={markPaid.isPending}
                label={markPaid.isPending ? 'Recording payment…' : 'Record payment'}
                onPress={confirmMarkPaid}
                tone="primary"
              />
            ) : finance.markPaidBlockedReason ? (
              <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.meta, { color: colors.muted }]}>
                Payment cannot be recorded — {MARK_PAID_BLOCKED_LABEL[finance.markPaidBlockedReason]}.
              </Text>
            ) : null}
          </View>
        </>
      ) : null}
    </FieldScreen>
  );
}

function DetailRow({ isLast, row }: { isLast: boolean; row: LoadFinanceDetailRow }) {
  const colors = useMobilePalette();
  return (
    <View
      style={[
        styles.detailRow,
        !isLast && { borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth },
      ]}>
      <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.meta, { color: colors.muted }]}>
        {row.label}
      </Text>
      <Text
        maxFontSizeMultiplier={1.7}
        numberOfLines={2}
        style={[mobileTypography.bodyStrong, { color: colors.ink, textAlign: 'right' }]}>
        {row.valueText ?? formatMoneyExact(row.valueCents)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: mobileLayout.screenGutter,
    gap: mobileLayout.sectionGap,
    paddingBottom: mobileLayout.bottomClearance,
  },
  section: { gap: mobileSpacing[1] },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: mobileSpacing[3] },
  identity: { gap: 3 },
  hero: { gap: mobileSpacing[2] },
  heroMetaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: mobileSpacing[3],
  },
  detailRow: {
    minHeight: 40,
    paddingVertical: mobileSpacing[2],
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: mobileSpacing[3],
  },
});
