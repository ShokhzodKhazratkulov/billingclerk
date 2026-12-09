import {
  Alert,
  Modal,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ModalProps,
  type TextInputProps,
} from 'react-native';
import type { ReactNode } from 'react';
import { SymbolView } from '@/components/symbol-view';
import {
  mobileLayout,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
} from './foundation';
import { KeyboardSafeView } from './keyboard-safe-area';
import { FieldPressable } from './mobile-components';

export function FieldTextInput({
  error,
  hint,
  label,
  multiline,
  ...props
}: TextInputProps & {
  error?: string;
  hint?: string;
  label: string;
}) {
  const palette = useMobilePalette();
  const describedBy = error ?? hint;
  return (
    <View style={styles.field}>
      <Text
        maxFontSizeMultiplier={1.8}
        style={[styles.fieldLabel, { color: palette.ink }]}>
        {label}
      </Text>
      <TextInput
        {...props}
        accessibilityLabel={props.accessibilityLabel ?? label}
        maxFontSizeMultiplier={props.maxFontSizeMultiplier ?? 2}
        multiline={multiline}
        placeholderTextColor={palette.faint}
        style={[
          styles.input,
          multiline && styles.multiline,
          {
            backgroundColor: palette.surface,
            borderColor: error ? palette.danger : palette.inputLine,
            color: palette.ink,
          },
          props.style,
        ]}
      />
      {describedBy ? (
        <Text
          accessibilityRole={error ? 'alert' : undefined}
          maxFontSizeMultiplier={2}
          style={[
            styles.hint,
            { color: error ? palette.dangerInk : palette.muted },
          ]}>
          {describedBy}
        </Text>
      ) : null}
    </View>
  );
}

export type ChoiceOption<Value extends string> = {
  label: string;
  value: Value;
};

export function ChoiceChipGroup<Value extends string>({
  disabled = false,
  label,
  multiple = true,
  onChange,
  options,
  values,
}: {
  disabled?: boolean;
  label: string;
  multiple?: boolean;
  onChange: (values: Value[]) => void;
  options: readonly ChoiceOption<Value>[];
  values: readonly Value[];
}) {
  const palette = useMobilePalette();
  return (
    <View accessibilityLabel={label} accessibilityRole={multiple ? undefined : 'radiogroup'} style={styles.choiceGroup}>
      {options.map((option) => {
        const selected = values.includes(option.value);
        return (
          <FieldPressable
            accessibilityLabel={`${label}: ${option.label}`}
            accessibilityRole={multiple ? 'checkbox' : 'radio'}
            accessibilityState={{
              checked: selected,
              disabled,
            }}
            disabled={disabled}
            key={option.value}
            onPress={() =>
              onChange(
                selected
                  ? values.filter((value) => value !== option.value)
                  : multiple
                    ? [...values, option.value]
                    : [option.value]
              )
            }
            restColor={!disabled && selected ? palette.selectedChip : palette.surfaceMuted}
            style={styles.chip}>
            <Text
              maxFontSizeMultiplier={1.8}
              style={[
                styles.chipText,
                { color: disabled ? palette.faint : selected ? palette.onSelectedChip : palette.muted },
              ]}>
              {option.label}
            </Text>
          </FieldPressable>
        );
      })}
    </View>
  );
}

export function FieldFormSheet({
  children,
  onClose,
  subtitle,
  supportedOrientations,
  title,
  visible,
}: {
  children: ReactNode;
  onClose: () => void;
  subtitle?: string;
  /** Orientations this sheet may present in. RN's Modal defaults to a
   *  PORTRAIT-ONLY mask on iPhone, so a sheet opened from a landscape-locked
   *  route rotates the whole interface to portrait and back again. Left
   *  undefined for every existing caller, all of which sit on portrait routes. */
  supportedOrientations?: ModalProps['supportedOrientations'];
  title: string;
  visible: boolean;
}) {
  const palette = useMobilePalette();
  return (
    <Modal
      animationType="slide"
      onRequestClose={onClose}
      presentationStyle="formSheet"
      supportedOrientations={supportedOrientations}
      visible={visible}>
      <KeyboardSafeView style={[styles.sheet, { backgroundColor: palette.canvas }]}>
        <View style={[styles.sheetHeader, { borderBottomColor: palette.line }]}>
          <View style={styles.sheetCopy}>
            <Text
              maxFontSizeMultiplier={1.7}
              style={[mobileTypography.sectionTitle, { color: palette.ink }]}>
              {title}
            </Text>
            {subtitle ? (
              <Text
                maxFontSizeMultiplier={2}
                style={[styles.sheetSubtitle, { color: palette.muted }]}>
                {subtitle}
              </Text>
            ) : null}
          </View>
          <FieldPressable
            accessibilityLabel={`Close ${title}`}
            accessibilityRole="button"
            hitSlop={8}
            onPress={onClose}
            restColor={palette.surfaceMuted}
            style={styles.close}>
            <SymbolView name="xmark" tintColor={palette.ink} size={16} />
          </FieldPressable>
        </View>
        <View style={styles.sheetBody}>{children}</View>
      </KeyboardSafeView>
    </Modal>
  );
}

export function confirmDestructiveAction({
  cancelLabel = 'Cancel',
  confirmLabel,
  message,
  onConfirm,
  title,
}: {
  cancelLabel?: string;
  confirmLabel: string;
  message: string;
  onConfirm: () => void;
  title: string;
}) {
  Alert.alert(title, message, [
    { style: 'cancel', text: cancelLabel },
    { onPress: onConfirm, style: 'destructive', text: confirmLabel },
  ]);
}

/**
 * The same native confirmation, for an act that CREATES a record rather than
 * destroying one.
 *
 * Identical mechanism to `confirmDestructiveAction` — one `Alert.alert`, the
 * only confirmation primitive this app has — with `style: 'default'` on the
 * confirm button. The distinction is not cosmetic: iOS renders `destructive` in
 * red, and colouring "report no damage" as a destructive act tells the driver
 * the opposite of what it does.
 */
export function confirmDeliberateAction({
  cancelLabel = 'Cancel',
  confirmLabel,
  message,
  onConfirm,
  title,
}: {
  cancelLabel?: string;
  confirmLabel: string;
  message: string;
  onConfirm: () => void;
  title: string;
}) {
  Alert.alert(title, message, [
    { style: 'cancel', text: cancelLabel },
    { onPress: onConfirm, style: 'default', text: confirmLabel },
  ]);
}

const styles = StyleSheet.create({
  field: { gap: 7 },
  fieldLabel: { ...mobileTypography.label },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
    paddingHorizontal: 13,
    ...mobileTypography.body,
  },
  multiline: { minHeight: 116, paddingTop: 12, textAlignVertical: 'top' },
  hint: { ...mobileTypography.micro },
  choiceGroup: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: mobileLayout.androidMinimumTouchTarget,
    maxWidth: '100%',
    flexShrink: 1,
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
    paddingHorizontal: 12,
    justifyContent: 'center',
  },
  chipText: { ...mobileTypography.label },
  sheet: { flex: 1 },
  sheetHeader: {
    minHeight: 72,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 18,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  sheetCopy: { flex: 1, minWidth: 0, gap: 2 },
  sheetSubtitle: { ...mobileTypography.meta },
  close: {
    width: mobileLayout.minimumTouchTarget,
    height: mobileLayout.minimumTouchTarget,
    borderRadius: mobileRadius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // `flex: 1` bounds this to the sheet's remaining height (below the fixed
  // header) so a consumer's own ScrollView (condition-mark-editor.tsx,
  // pti-defect-sheet.tsx) can compute a real scrollable range instead of
  // growing to fit unbounded content — otherwise a ScrollView here cannot
  // scroll at all, keyboard or not.
  sheetBody: { flex: 1, padding: 18, gap: 16 },
});
