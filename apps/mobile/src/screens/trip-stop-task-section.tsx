import type { ComponentProps } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import { formatUSD } from '@billingclerk/shared/money';
import {
  FieldAction,
  SectionHeader,
  StatusIndicator,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import { readableStatus } from '@/domain/format';
import {
  tripMovementAction,
  type TripMovementAction,
} from '@/domain/trip-execution-ui';
import { movementVehicleLabel, type TripStopTask } from '@/domain/trip-work';
import { useApp } from '@/providers/app-provider';
import { platformDeviceName } from '@/lib/platform-copy';

export function TripStopTaskSection({
  accessibilityLayout,
  actionsBlocked,
  busyMovementId,
  codEligible,
  codQueued,
  empty,
  onAction,
  stopReached,
  tasks,
  title,
}: {
  accessibilityLayout: boolean;
  actionsBlocked: boolean;
  busyMovementId: string | null;
  codEligible: (task: TripStopTask) => boolean;
  codQueued: (task: TripStopTask) => boolean;
  empty: string;
  onAction: (task: TripStopTask, action: TripMovementAction) => void;
  stopReached: boolean;
  tasks: TripStopTask[];
  title: string;
}) {
  const palette = useMobilePalette();
  const { profile } = useApp();
  return (
    <View style={styles.section}>
      <SectionHeader
        accessibilityLayout={accessibilityLayout}
        detail={`${tasks.length} vehicle${tasks.length === 1 ? '' : 's'}`}
        title={title}
      />
      {tasks.length > 0 ? (
        <View style={styles.taskStack}>
          {tasks.map((task) => {
            const action = tripMovementAction(task, {
              stopReached,
              driverId: profile.driverId,
              codEligible: codEligible(task),
              codQueued: codQueued(task),
            });
            return (
              <TripStopTaskCard
                action={action}
                actionsBlocked={actionsBlocked}
                busy={busyMovementId === task.movement.id}
                key={`${task.phase}:${task.movement.id}`}
                onAction={() => onAction(task, action)}
                task={task}
              />
            );
          })}
        </View>
      ) : (
        <View style={[styles.emptyCard, { backgroundColor: palette.surface }]}>
          <Text maxFontSizeMultiplier={1.9} style={[styles.emptyText, { color: palette.muted }]}>
            {empty}
          </Text>
        </View>
      )}
    </View>
  );
}

function TripStopTaskCard({
  action,
  actionsBlocked,
  busy,
  onAction,
  task,
}: {
  action: TripMovementAction;
  actionsBlocked: boolean;
  busy: boolean;
  onAction: () => void;
  task: TripStopTask;
}) {
  const palette = useMobilePalette();
  const evidence = task.evidence;
  const cod = task.phase === (task.load?.cod.collectionStage ?? 'Delivery') ? task.load?.cod ?? null : null;
  const evidenceLine = task.load?.cargoInspectionPolicy
    ? "Vehicle inspection handled in the broker app"
    : evidence.signed
    ? `${task.phase} signed · ${evidence.photoCount} photo${evidence.photoCount === 1 ? '' : 's'}`
    : `${task.phase} signature missing · ${evidence.photoCount} photo${evidence.photoCount === 1 ? '' : 's'}`;
  const disabled =
    busy ||
    action.kind === 'complete' ||
    action.kind === 'disabled' ||
    (actionsBlocked && action.kind === 'command');

  return (
    <View style={[styles.taskCard, { backgroundColor: palette.surface }]}>
      <View style={styles.taskTop}>
        <View style={styles.taskCopy}>
          <Text maxFontSizeMultiplier={1.8} style={[styles.taskTitle, { color: palette.ink }]}>
            {movementVehicleLabel(task.movement)}
          </Text>
          <Text maxFontSizeMultiplier={1.9} style={[styles.taskMeta, { color: palette.muted }]}>
            {task.load?.loadNumber ?? 'Unnumbered load'}
            {task.movement.vehicle.vinLast6
              ? ` · VIN ${task.movement.vehicle.vinLast6}`
              : ''}
          </Text>
        </View>
        <StatusIndicator
          label={readableStatus(task.movement.status)}
          tone={task.movement.status === 'Delivered' ? 'success' : 'neutral'}
        />
      </View>

      <View style={[styles.summary, { borderColor: palette.line }]}>
        <SummaryRow
          icon="camera.fill"
          label={evidenceLine}
          tone={task.load?.cargoInspectionPolicy ? palette.muted : evidence.signed ? palette.success : palette.warning}
        />
        {!task.load?.cargoInspectionPolicy ? <SummaryRow
          icon="car.side.fill"
          label={
            evidence.conditionRecorded
              ? 'No-damage condition statement saved'
              : evidence.signed
                ? 'Signed condition record saved'
                : 'Condition statement not yet confirmed'
          }
          tone={evidence.conditionRecorded || evidence.signed ? palette.success : palette.warning}
        /> : null}
      </View>

      {cod?.required ? (
        <View style={[styles.cod, { backgroundColor: palette.warningSoft }]}>
          <Text maxFontSizeMultiplier={1.8} style={[styles.codTitle, { color: palette.warningInk }]}>
            {cod.paymentMethod === "COP" ? "COP at pickup" : "COD at delivery"}
          </Text>
          <Text maxFontSizeMultiplier={1.8} style={[styles.codBody, { color: palette.ink }]}>
            {cod.amountDueCents === null
              ? 'Amount awaiting confirmed allocation'
              : `${formatUSD(cod.amountDueCents)} due`}
          </Text>
          <Text maxFontSizeMultiplier={1.9} style={[styles.codMeta, { color: palette.muted }]}>
            {cod.collection
              ? `${codOutcomeLabel(cod.collection.outcome)} · ${formatUSD(cod.collection.amountCents)} reported`
              : 'No collection reported'}
          </Text>
        </View>
      ) : null}

      {task.exceptionMessages.length > 0 ? (
        <View style={[styles.exceptions, { backgroundColor: palette.dangerSoft }]}>
          <Text maxFontSizeMultiplier={1.8} style={[styles.exceptionTitle, { color: palette.dangerInk }]}>
            Needs attention
          </Text>
          {task.exceptionMessages.map((message, index) => (
            <Text
              key={`${task.movement.id}:exception:${index}`}
              maxFontSizeMultiplier={1.9}
              style={[styles.exceptionBody, { color: palette.ink }]}>
              {message}
            </Text>
          ))}
        </View>
      ) : null}

      <FieldAction
        disabled={disabled}
        haptic={disabled ? undefined : 'confirmation'}
        label={busy ? `Saving on this ${platformDeviceName}…` : action.label}
        onPress={onAction}
        tone={action.kind === 'inspection' || action.kind === 'cod' ? 'secondary' : 'primary'}
      />
      {action.kind === 'disabled' ? (
        <Text maxFontSizeMultiplier={1.9} style={[styles.actionReason, { color: palette.muted }]}>
          {action.reason}
        </Text>
      ) : actionsBlocked && action.kind === 'command' ? (
        <Text maxFontSizeMultiplier={1.9} style={[styles.actionReason, { color: palette.muted }]}>
          Resolve the queued Trip action above before advancing another movement.
        </Text>
      ) : null}
    </View>
  );
}

function codOutcomeLabel(outcome: 'full' | 'none' | 'partial' | 'office' | 'other') {
  switch (outcome) {
    case 'full': return 'Collected in full';
    case 'none': return 'Not collected';
    case 'partial': return 'Partially collected';
    case 'office': return 'Collected by office';
    case 'other': return 'Other outcome';
  }
}

function SummaryRow({
  icon,
  label,
  tone,
}: {
  icon: ComponentProps<typeof SymbolView>['name'];
  label: string;
  tone: string;
}) {
  const palette = useMobilePalette();
  return (
    <View style={styles.summaryRow}>
      <SymbolView name={icon} size={16} tintColor={tone} />
      <Text maxFontSizeMultiplier={1.9} style={[styles.summaryText, { color: palette.ink }]}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 12 },
  taskStack: { gap: 12 },
  taskCard: { borderCurve: 'continuous', borderRadius: mobileRadius.card, gap: 13, padding: 16 },
  taskTop: { alignItems: 'flex-start', flexDirection: 'row', gap: 10 },
  taskCopy: { flex: 1, gap: 3, minWidth: 0 },
  taskTitle: { ...mobileTypography.cardTitle },
  taskMeta: { ...mobileTypography.meta },
  summary: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 9,
    paddingVertical: 12,
  },
  summaryRow: { alignItems: 'center', flexDirection: 'row', gap: 8 },
  summaryText: { ...mobileTypography.meta, flex: 1 },
  cod: { borderCurve: 'continuous', borderRadius: mobileRadius.control, gap: 4, padding: 12 },
  codTitle: { ...mobileTypography.label },
  codBody: { ...mobileTypography.bodyStrong, fontVariant: ['tabular-nums'] },
  codMeta: { ...mobileTypography.meta },
  exceptions: { borderCurve: 'continuous', borderRadius: mobileRadius.control, gap: 4, padding: 12 },
  exceptionTitle: { ...mobileTypography.label },
  exceptionBody: { ...mobileTypography.meta },
  actionReason: { ...mobileTypography.micro },
  emptyCard: { borderCurve: 'continuous', borderRadius: mobileRadius.card, padding: 18 },
  emptyText: { ...mobileTypography.body },
});
