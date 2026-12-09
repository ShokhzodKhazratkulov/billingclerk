import { useState } from 'react';
import {
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SymbolView } from '@/components/symbol-view';
import { triggerFieldHaptic } from '@/design/interaction';
import {
  ChoiceChipGroup,
  FieldFormSheet,
  FieldPressable,
  FieldTextInput,
  mobileRadius,
  mobileShadow,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import type {
  MobileDriver,
  MobileLoad,
  OperationsException,
} from '@/domain/types';

export type OperationsCommand = {
  load: MobileLoad;
  mode: 'assign' | 'exception' | 'checkin';
};

const EXCEPTION_CATEGORIES = [
  'Access',
  'Delay',
  'Mechanical',
  'Paperwork',
  'Safety',
  'Vehicle',
  'Other',
] as const;
const EXCEPTION_SEVERITIES = ['Low', 'Medium', 'High', 'Critical'] as const;

export function DispatchActions({
  disabled,
  exception,
  load,
  onAssign,
  onCheckin,
  onException,
  onReleaseVehicle,
}: {
  disabled: boolean;
  exception: OperationsException | null;
  load: MobileLoad;
  onAssign: () => void;
  onCheckin: () => void;
  onException: () => void;
  /** Present only while a vehicle on this load is reported missing and not yet
   *  released. It is the office half of the evidence gate's only other exit. */
  onReleaseVehicle?: () => void;
}) {
  const palette = useMobilePalette();
  return (
    <View style={styles.actions}>
      <QueueAction
        disabled={disabled}
        icon="person.crop.circle.badge.checkmark"
        label={load.driver ? 'Reassign' : 'Assign'}
        onPress={onAssign}
      />
      <QueueAction
        disabled={disabled}
        icon={
          exception?.status === 'Acknowledged'
            ? 'checkmark.circle'
            : 'exclamationmark.triangle'
        }
        label={
          !exception
            ? 'Report issue'
            : exception.status === 'Open'
              ? 'Acknowledge'
              : 'Resolve'
        }
        onPress={onException}
        warning={exception?.status !== 'Acknowledged'}
      />
      <QueueAction
        disabled={disabled || !load.driver}
        icon="phone.arrow.up.right"
        label="Log check-in"
        onPress={onCheckin}
      />
      {onReleaseVehicle ? (
        <QueueAction
          disabled={disabled}
          icon="car.side.arrowtriangle.up"
          label="Vehicle missing"
          onPress={onReleaseVehicle}
          warning
        />
      ) : null}
      {exception ? (
        <View
          accessibilityRole="alert"
          style={[
            styles.exceptionSummary,
            { backgroundColor: palette.warningSoft },
          ]}>
          <Text
            numberOfLines={2}
            style={[styles.exceptionText, { color: palette.warningInk }]}>
            {exception.severity} · {exception.category} · {exception.summary}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function QueueAction({
  disabled,
  icon,
  label,
  onPress,
  warning = false,
}: {
  disabled: boolean;
  icon:
    | 'person.crop.circle.badge.checkmark'
    | 'checkmark.circle'
    | 'exclamationmark.triangle'
    | 'phone.arrow.up.right'
    | 'car.side.arrowtriangle.up';
  label: string;
  onPress: () => void;
  warning?: boolean;
}) {
  const palette = useMobilePalette();
  const fill = disabled
    ? palette.surfaceMuted
    : warning
      ? palette.warningSoft
      : palette.surface;
  const borderColor = disabled
    ? palette.line
    : warning
      ? palette.warning
      : palette.line;
  const ink = disabled ? palette.faint : warning ? palette.warningInk : palette.ink;
  return (
    <FieldPressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => {
        void triggerFieldHaptic('selection');
        onPress();
      }}
      restColor={fill}
      style={[styles.queueAction, { borderColor }]}>
      <SymbolView name={icon} tintColor={ink} size={14} />
      <Text style={[styles.queueActionText, { color: ink }]}>{label}</Text>
    </FieldPressable>
  );
}

export function OperationsCommandSheet({
  command,
  disabled,
  drivers,
  onAssign,
  onClose,
  onReportException,
  onSubmitCheckin,
}: {
  command: OperationsCommand | null;
  disabled: boolean;
  drivers: MobileDriver[];
  onAssign: (driverId: string | null) => Promise<void>;
  onClose: () => void;
  onReportException: (input: {
    category: (typeof EXCEPTION_CATEGORIES)[number];
    severity: (typeof EXCEPTION_SEVERITIES)[number];
    summary: string;
  }) => Promise<void>;
  onSubmitCheckin: (note: string) => Promise<void>;
}) {
  const palette = useMobilePalette();
  const [note, setNote] = useState('');
  const [categories, setCategories] = useState<
    (typeof EXCEPTION_CATEGORIES)[number][]
  >(['Delay']);
  const [severities, setSeverities] = useState<
    (typeof EXCEPTION_SEVERITIES)[number][]
  >(['Medium']);
  const title =
    command?.mode === 'assign'
      ? 'Assign driver'
      : command?.mode === 'exception'
        ? 'Report operations issue'
        : 'Log phone check-in';

  const resetAndClose = () => {
    setNote('');
    setCategories(['Delay']);
    setSeverities(['Medium']);
    onClose();
  };
  const run = async (action: () => Promise<void>) => {
    try {
      await action();
      resetAndClose();
    } catch (cause) {
      Alert.alert(
        'Dispatch command failed',
        cause instanceof Error
          ? cause.message
          : 'The operation could not be completed.'
      );
    }
  };

  return (
    <FieldFormSheet
      onClose={resetAndClose}
      subtitle={
        command
          ? `${command.load.loadNumber ?? 'Unnumbered load'} · ${command.load.origin} → ${command.load.destination}`
          : undefined
      }
      title={title}
      visible={command !== null}>
      {command?.mode === 'assign' ? (
        <ScrollView
          contentContainerStyle={styles.sheetList}
          style={styles.sheetScroll}>
          {command.load.driver ? (
            <DriverChoice
              detail="Return this load to the unassigned queue"
              disabled={disabled}
              name="Unassign"
              onPress={() => void run(() => onAssign(null))}
              selected={false}
              warning
            />
          ) : null}
          {drivers
            .filter(
              (driver) =>
                driver.status !== 'Inactive' &&
                driver.availabilityStatus !== 'OffDuty'
            )
            .map((driver) => (
              <DriverChoice
                detail={[
                  driver.truckNumber ? `Unit ${driver.truckNumber}` : null,
                  driver.trailerType,
                  driver.type,
                  driver.availabilityStatus,
                ]
                  .filter(Boolean)
                  .join(' · ')}
                disabled={disabled}
                key={driver.id}
                name={driver.name}
                onPress={() => void run(() => onAssign(driver.id))}
                selected={command.load.driver?.id === driver.id}
              />
            ))}
        </ScrollView>
      ) : (
        <ScrollView
          contentContainerStyle={styles.sheetList}
          keyboardShouldPersistTaps="handled"
          style={styles.formScroll}>
          {command?.mode === 'exception' ? (
            <>
              <View style={styles.choiceSection}>
                <Text style={[styles.choiceLabel, { color: palette.ink }]}>
                  Category
                </Text>
                <ChoiceChipGroup
                  label="Exception category"
                  multiple={false}
                  onChange={setCategories}
                  options={EXCEPTION_CATEGORIES.map((value) => ({
                    label: value,
                    value,
                  }))}
                  values={categories}
                />
              </View>
              <View style={styles.choiceSection}>
                <Text style={[styles.choiceLabel, { color: palette.ink }]}>
                  Severity
                </Text>
                <ChoiceChipGroup
                  label="Exception severity"
                  multiple={false}
                  onChange={setSeverities}
                  options={EXCEPTION_SEVERITIES.map((value) => ({
                    label: value,
                    value,
                  }))}
                  values={severities}
                />
              </View>
            </>
          ) : null}
          <FieldTextInput
            autoCapitalize="sentences"
            label={command?.mode === 'exception' ? 'Summary' : 'Check-in note'}
            maxLength={500}
            multiline
            onChangeText={setNote}
            placeholder={
              command?.mode === 'exception'
                ? 'What happened, what is blocked, and what is needed?'
                : 'Who was contacted and what changed?'
            }
            value={note}
          />
          <SubmitAction
            disabled={disabled || note.trim().length < 3}
            label={command?.mode === 'exception' ? 'Report issue' : 'Save check-in'}
            onPress={() =>
              void run(() =>
                command?.mode === 'exception'
                  ? onReportException({
                      category: categories[0] ?? 'Other',
                      severity: severities[0] ?? 'Medium',
                      summary: note.trim(),
                    })
                  : onSubmitCheckin(note.trim())
              )
            }
            palette={palette}
          />
        </ScrollView>
      )}
    </FieldFormSheet>
  );
}

/**
 * The sheet's one prominent action, so it takes the primary Electric Blue
 * tone (rule 7) — never the achromatic ink fill the raw Pressable used here
 * before. Disabled is a real derived tone, not an opacity ghost (rule 8).
 */
function SubmitAction({
  disabled,
  label,
  onPress,
  palette,
}: {
  disabled: boolean;
  label: string;
  onPress: () => void;
  palette: ReturnType<typeof useMobilePalette>;
}) {
  return (
    <FieldPressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      pressedColor={palette.actionPressed}
      restColor={disabled ? palette.surfaceMuted : palette.action}
      style={styles.submit}>
      <Text
        style={[
          styles.submitText,
          { color: disabled ? palette.faint : palette.onAction },
        ]}>
        {label}
      </Text>
    </FieldPressable>
  );
}

function DriverChoice({
  detail,
  disabled,
  name,
  onPress,
  selected,
  warning = false,
}: {
  detail: string;
  disabled: boolean;
  name: string;
  onPress: () => void;
  selected: boolean;
  warning?: boolean;
}) {
  const palette = useMobilePalette();
  // Real derived tone when disabled (rule 8) — the row is "disabled" once
  // it is already selected, so it must read as settled, not dimmed.
  const fill = disabled
    ? palette.surfaceMuted
    : selected
      ? palette.infoSoft
      : palette.surfaceMuted;
  return (
    <FieldPressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled: disabled || selected }}
      disabled={disabled || selected}
      onPress={onPress}
      restColor={fill}
      style={[styles.driverChoice, warning && { borderWidth: 1, borderColor: palette.danger }]}>
      <View style={styles.driverChoiceCopy}>
        <Text
          style={[
            styles.driverChoiceName,
            { color: disabled ? palette.faint : warning ? palette.dangerInk : palette.ink },
          ]}>
          {name}
        </Text>
        <Text style={[styles.driverChoiceDetail, { color: palette.muted }]}>
          {detail}
        </Text>
      </View>
      <SymbolView
        name={selected ? 'checkmark.circle.fill' : 'chevron.right'}
        tintColor={selected ? palette.info : palette.faint}
        size={selected ? 20 : 17}
      />
    </FieldPressable>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  queueAction: {
    minHeight: 40,
    borderRadius: mobileRadius.control,
    borderWidth: 1,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  queueActionText: { ...mobileTypography.micro, fontWeight: '500' },
  exceptionSummary: {
    width: '100%',
    borderRadius: mobileRadius.control,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  exceptionText: { ...mobileTypography.micro },
  sheetScroll: { maxHeight: 460 },
  formScroll: { flex: 1, minHeight: 0 },
  sheetList: { gap: 9, paddingBottom: 36 },
  choiceSection: { gap: 8 },
  choiceLabel: { ...mobileTypography.label },
  // No border by default (rule 5) — a `warning` row is a semantic callout
  // (matches the `FieldAlert` precedent) and keeps its accent border inline.
  driverChoice: {
    minHeight: 68,
    borderRadius: mobileRadius.control,
    paddingHorizontal: 14,
    paddingVertical: 11,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  driverChoiceCopy: { flex: 1, minWidth: 0, gap: 2 },
  driverChoiceName: { ...mobileTypography.bodyStrong },
  driverChoiceDetail: { ...mobileTypography.micro },
  submit: {
    minHeight: 50,
    borderRadius: mobileRadius.control,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
    ...mobileShadow.sheet,
  },
  submitText: { ...mobileTypography.bodyStrong },
});
