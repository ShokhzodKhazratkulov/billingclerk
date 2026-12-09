import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { usePullToRefresh } from '@/lib/use-pull-to-refresh';
import { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  FieldAction,
  FieldAlert,
  FieldScreen,
  SectionHeader,
  StatusIndicator,
  mobileLayout,
  mobileSpacing,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import { ChoiceChipGroup, FieldTextInput } from '@/design/form-components';
import { cents, formatDateUTC, formatMoneyExact } from '@/domain/format';
import {
  EXPENSE_DAY_ERRORS,
  MAX_EXPENSE_CENTS,
  MAX_EXPENSE_NOTE,
  emptyDraft,
  expenseDayIssue,
  newExpenseRequestId,
  parseExpenseAmountCents,
  type ExpenseCategory,
  type ExpenseDraft,
} from '@/lib/expense-form';
import {
  decideExpense,
  expenseListQueryKey,
  expenseSubmitRecovery,
  fetchExpenses,
  moneyWriteFailureMessage,
} from '@/lib/finance';
import type { MobileExpenseRow } from '@/lib/finance-schemas';
import { platformDeviceName } from '@/lib/platform-copy';
import { useApp } from '@/providers/app-provider';
import { useOfflineSync } from '@/providers/offline-sync-provider';
import { expenseCategoryLabel, expenseStatusTone } from './expenses-contract';

const CATEGORY_OPTIONS: readonly { value: ExpenseCategory; label: string }[] = [
  { value: 'fuel', label: 'Fuel' },
  { value: 'toll', label: 'Toll' },
  { value: 'lumper', label: 'Lumper' },
  { value: 'repair', label: 'Repair' },
  { value: 'other', label: 'Other' },
];

/**
 * Expense claims.
 *
 * A driver sees their own submissions; an approver sees the org queue. The
 * server decides both the scope and `canDecide`, and re-checks on every
 * mutation — this screen only draws what it is told (C-2). In particular
 * `canDecide` is already false on a claim the viewer submitted themselves, so
 * the approve control never appears for one's own money.
 */
export function ExpensesScreen() {
  const colors = useMobilePalette();
  const queryClient = useQueryClient();
  const { authenticationKey, isDemo } = useApp();
  const { pendingIntents, queueExpenseClaim } = useOfflineSync();

  const query = useQuery({
    queryKey: expenseListQueryKey(authenticationKey),
    queryFn: fetchExpenses,
    enabled: !isDemo && authenticationKey !== null,
  });
  const pull = usePullToRefresh(query.refetch);

  const [draft, setDraft] = useState<ExpenseDraft>(emptyDraft);
  const editDraft = (patch: Partial<ExpenseDraft>) =>
    setDraft((current) => ({ ...current, ...patch }));
  /**
   * The identity of the CLAIM BEING FILED, which is not the same thing as its
   * contents.
   *
   * The outbox dedupes on a subject key, and the obvious key here — category,
   * day and amount — is WRONG in a way that costs a driver money: two $42.00
   * fuel stops on the same day are two claims, and a content key would silently
   * fold them into one. A claim's subject is the filing itself.
   *
   * Rotated with the draft on success, exactly as the old `requestId` state was,
   * which gives the property that motivated it: two taps of Submit on one draft
   * are one claim, and a genuinely new filing starts from a fresh draft and
   * therefore a fresh key.
   */
  const [filingKey, setFilingKey] = useState(newExpenseRequestId);

  const parsedCents = parseExpenseAmountCents(draft.amountText);
  const amountValid =
    Number.isInteger(parsedCents) &&
    parsedCents > 0 &&
    parsedCents <= MAX_EXPENSE_CENTS;
  const dayIssue = expenseDayIssue(draft.dateText);
  const canFile = amountValid && dayIssue === null;

  const submit = useMutation({
    mutationFn: async () => {
      // C-5 at the durable edge. `parseExpenseAmountCents` is the money
      // authority and `amountValid` gates the button on it; `queueExpenseClaim`
      // re-checks integer-and-above-zero before writing, because a value that
      // becomes durable is treated as validated by everything that reads it
      // afterwards. It throws rather than coercing.
      await queueExpenseClaim(null, filingKey, {
        category: draft.category,
        amountCents: parsedCents,
        incurredOn: draft.dateText,
        note: draft.note.trim() ? draft.note.trim() : null,
      });
    },
    onSuccess: () => {
      setDraft(emptyDraft());
      setFilingKey(newExpenseRequestId());
    },
    onError: (error: Error) => {
      Alert.alert('Claim not saved', expenseSubmitRecovery(error).message);
    },
    // C-4, and settled not success — the property is unchanged, its trigger is
    // not. The list still has to go stale whether or not the app heard back,
    // because a submit whose RESPONSE was lost still wrote the row and a driver
    // told "not recorded" will file the same money again. What changed is that
    // the lost response is now the OUTBOX's problem: it retries under the same
    // requestId until the server answers, so the reconciliation is a real one
    // rather than a hopeful refetch. The post-drain invalidation lives in
    // `offline-sync-provider`; this one covers the online case, where the claim
    // lands while the driver is still looking at the list.
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: expenseListQueryKey(authenticationKey),
      });
    },
  });

  const decide = useMutation({
    mutationFn: ({
      expenseId,
      decision,
    }: {
      expenseId: string;
      decision: 'Approved' | 'Rejected';
    }) => decideExpense(expenseId, { decision }),
    onError: (error: Error) => {
      Alert.alert('Decision not recorded', moneyWriteFailureMessage(error));
    },
    // Settled, not success: a decision whose response was lost still wrote the
    // row, and a 409 "already decided" means the screen is stale either way.
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: expenseListQueryKey(authenticationKey),
      });
    },
  });

  const expenses = query.data?.expenses ?? [];
  const summary = query.data?.summary ?? null;
  // Server-decided (C-2): the form is drawn only when the viewer holds
  // `expenses.submit`; the POST re-checks the same capability.
  const canSubmit = query.data?.canSubmit ?? false;

  /**
   * Claims written on this phone that the office has not taken yet.
   *
   * Drawn ABOVE the server's list rather than merged into it, and that
   * separation is the honest part: a claim the server has is a claim the office
   * can approve, and a claim in this outbox is neither. Folding them into one
   * list would let the screen show a pending decision on money nobody has been
   * told about — the same rule `stopAccountability` follows when it refuses to
   * sum confirmed and locally-accounted vehicles.
   */
  const queuedClaims = pendingIntents.filter(
    (intent) => intent.payload.kind === 'expense-claim'
  );

  const confirmDecision = (
    expense: MobileExpenseRow,
    decision: 'Approved' | 'Rejected'
  ) => {
    Alert.alert(
      `${decision === 'Approved' ? 'Approve' : 'Reject'} expense?`,
      `${formatMoneyExact(cents(expense.amountCents))} · ${expenseCategoryLabel(expense.category)} · ${
        expense.driverName ?? 'driver'
      }`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: decision === 'Approved' ? 'Approve' : 'Reject',
          style: decision === 'Approved' ? 'default' : 'destructive',
          onPress: () => decide.mutate({ expenseId: expense.id, decision }),
        },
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
        <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
          Expenses are unavailable in demo mode.
        </Text>
      ) : query.isPending ? (
        <View style={styles.loadingRow}>
          <ActivityIndicator color={colors.action} />
          <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
            Loading expenses…
          </Text>
        </View>
      ) : query.isError ? (
        <View style={styles.section}>
          <FieldAlert detail="The expense list could not be loaded." title="Expenses unavailable" tone="danger" />
          <FieldAction label="Retry expenses" onPress={() => void query.refetch()} />
        </View>
      ) : (
        <>
          {summary ? (
            <View style={styles.hero}>
              <Text maxFontSizeMultiplier={1.7} style={[mobileTypography.overline, { color: colors.faint }]}>
                AWAITING DECISION
              </Text>
              <Text
                adjustsFontSizeToFit
                maxFontSizeMultiplier={1.4}
                numberOfLines={1}
                style={[mobileTypography.heroValue, { color: colors.ink }]}>
                {formatMoneyExact(cents(summary.submittedCents))}
              </Text>
              <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
                {summary.submittedCount} pending · {formatMoneyExact(cents(summary.approvedCents))} approved
              </Text>
              {summary.truncated ? (
                <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.warningInk }]}>
                  Showing the first {expenses.length} claims — totals describe this window.
                </Text>
              ) : null}
            </View>
          ) : null}

          {canSubmit ? (
            <View style={styles.section}>
              <SectionHeader accessibilityLayout={false} title="New claim" />
              <View style={styles.form}>
                <ChoiceChipGroup
                  label="Category"
                  multiple={false}
                  options={CATEGORY_OPTIONS}
                  values={[draft.category]}
                  onChange={(next) => {
                    if (next[0]) editDraft({ category: next[0] });
                  }}
                />
                <FieldTextInput
                  label="Amount"
                  keyboardType="decimal-pad"
                  value={draft.amountText}
                  onChangeText={(value) => editDraft({ amountText: value })}
                  error={
                    draft.amountText.length > 0 && !amountValid
                      ? 'Enter an amount like 125.00'
                      : undefined
                  }
                />
                <FieldTextInput
                  label="Date incurred"
                  keyboardType="numbers-and-punctuation"
                  value={draft.dateText}
                  onChangeText={(value) => editDraft({ dateText: value })}
                  error={dayIssue ? EXPENSE_DAY_ERRORS[dayIssue] : undefined}
                />
                <FieldTextInput
                  label="Note"
                  multiline
                  maxLength={MAX_EXPENSE_NOTE}
                  value={draft.note}
                  onChangeText={(value) => editDraft({ note: value })}
                  hint="Optional detail for the office."
                />
              </View>

              <FieldAction
                disabled={!canFile || submit.isPending}
                haptic="confirmation"
                label={
                  submit.isPending
                    ? 'Submitting…'
                    : canFile
                      ? `Submit ${formatMoneyExact(cents(parsedCents))} claim`
                      : 'Submit claim'
                }
                onPress={() => submit.mutate()}
                tone="primary"
              />
              {submit.isError ? (
                <FieldAlert
                  detail={`Last attempt failed: ${expenseSubmitRecovery(submit.error).message}`}
                  title="Claim not saved"
                  tone="warning"
                />
              ) : null}
            </View>
          ) : null}

          {queuedClaims.length > 0 ? (
            <View style={styles.section}>
              <SectionHeader
                accessibilityLayout={false}
                detail="Not sent yet — these send by themselves"
                title={`Saved on this ${platformDeviceName}`}
              />
              <View>
                {queuedClaims.map((intent, index) => (
                  <View
                    key={intent.id}
                    style={[
                      styles.queuedRow,
                      index === queuedClaims.length - 1
                        ? null
                        : { borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth },
                    ]}>
                    <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.rowTitle, { color: colors.ink }]}>
                      {intent.payload.kind === 'expense-claim'
                        ? `${formatMoneyExact(cents(intent.payload.value.amountCents))} · ${expenseCategoryLabel(intent.payload.value.category)}`
                        : ''}
                    </Text>
                    <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
                      {intent.status === 'syncing'
                        ? 'Sending to the office…'
                        : intent.status === 'needs_attention' || intent.status === 'blocked'
                          ? (intent.error ?? 'The office refused this claim.')
                          : 'Waiting for signal. It is safe here until then.'}
                    </Text>
                  </View>
                ))}
              </View>
            </View>
          ) : null}

          <View style={styles.section}>
            <SectionHeader accessibilityLayout={false} detail="Newest first" title="Claims" />
            {expenses.length === 0 ? (
              <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
                No expense claims yet.
              </Text>
            ) : (
              <View>
                {expenses.map((expense, index) => (
                  <ExpenseRow
                    canDecideDisabled={decide.isPending}
                    expense={expense}
                    isLast={index === expenses.length - 1}
                    key={expense.id}
                    onDecide={confirmDecision}
                  />
                ))}
              </View>
            )}
          </View>
        </>
      )}
    </FieldScreen>
  );
}

function ExpenseRow({
  canDecideDisabled,
  expense,
  isLast,
  onDecide,
}: {
  canDecideDisabled: boolean;
  expense: MobileExpenseRow;
  isLast: boolean;
  onDecide: (expense: MobileExpenseRow, decision: 'Approved' | 'Rejected') => void;
}) {
  const colors = useMobilePalette();
  return (
    <View
      style={[
        styles.expenseRow,
        !isLast && { borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth },
      ]}>
      <View style={styles.rowTop}>
        <View style={styles.rowCopy}>
          <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.rowTitle, { color: colors.ink }]}>
            {expenseCategoryLabel(expense.category)} · {expense.driverName ?? 'Driver'}
          </Text>
          <Text
            maxFontSizeMultiplier={1.9}
            numberOfLines={1}
            style={[mobileTypography.meta, { color: colors.muted }]}>
            {formatDateUTC(expense.incurredOn)}
            {expense.loadNumber ? ` · ${expense.loadNumber}` : ''}
            {expense.hasReceipt ? ' · receipt' : ''}
          </Text>
        </View>
        <Text maxFontSizeMultiplier={1.7} style={[mobileTypography.numeric, { color: colors.ink }]}>
          {formatMoneyExact(cents(expense.amountCents))}
        </Text>
      </View>
      {expense.note ? (
        <Text maxFontSizeMultiplier={1.9} style={[mobileTypography.meta, { color: colors.muted }]}>
          {expense.note}
        </Text>
      ) : null}
      <View style={styles.rowBottom}>
        <StatusIndicator label={expense.status} tone={expenseStatusTone(expense.status)} />
        {expense.canDecide ? (
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Reject expense"
              disabled={canDecideDisabled}
              hitSlop={8}
              style={styles.decisionButton}
              onPress={() => onDecide(expense, 'Rejected')}>
              <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.bodyStrong, { color: colors.dangerInk }]}>
                Reject
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Approve expense"
              disabled={canDecideDisabled}
              hitSlop={8}
              style={styles.decisionButton}
              onPress={() => onDecide(expense, 'Approved')}>
              <Text maxFontSizeMultiplier={1.8} style={[mobileTypography.bodyStrong, { color: colors.successInk }]}>
                Approve
              </Text>
            </Pressable>
          </View>
        ) : null}
      </View>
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
  section: { gap: mobileSpacing[3] },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: mobileSpacing[3] },
  hero: { gap: mobileSpacing[2] },
  form: { gap: mobileSpacing[4] },
  queuedRow: { paddingVertical: mobileSpacing[3], gap: 3 },
  expenseRow: { paddingVertical: mobileSpacing[3], gap: mobileSpacing[2] },
  rowTop: { flexDirection: 'row', alignItems: 'flex-start', gap: mobileSpacing[3] },
  rowCopy: { flex: 1, minWidth: 0, gap: 3 },
  rowBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  actions: { flexDirection: 'row', gap: mobileSpacing[4] },
  decisionButton: { minHeight: 44, justifyContent: 'center' },
});
