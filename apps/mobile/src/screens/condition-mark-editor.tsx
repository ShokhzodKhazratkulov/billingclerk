import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  DAMAGE_CODES,
  type DamageCode,
} from '@billingclerk/shared/inspection-shared';

import {
  FieldAction,
  FieldFormSheet,
  FieldPressable,
  FieldTextInput,
  mobileRadius,
  mobileTypography,
  triggerFieldHaptic,
  useMobilePalette,
} from '@/design';
import { conditionCodeOptions } from '@/inspection/condition-sheet-contract';

/** What the editor decides. The diagram owns where the mark IS. */
export interface ConditionMarkDraft {
  code: DamageCode;
  note: string | null;
}

/**
 * What a condition mark IS — code, note, and the optional close-up.
 *
 * Lifted from the deleted in-camera sheet, which owned both the placement and
 * the description. The diagram owns placement now, so this surface never asks
 * WHERE: the driver already answered that by tapping the car. The code chips,
 * the "More types" fold and the note field are the sheet's, unchanged, because
 * they were never the part that was wrong.
 *
 * There is no orientation table here. The sheet needed one because it opened
 * inside the landscape-locked camera and RN's Modal masks to portrait; the
 * diagram is a portrait route, so the default is correct.
 */
export function ConditionMarkEditor({
  area,
  busy,
  canAddCloseUp,
  closeUpNotice,
  editing,
  initialCode,
  initialNote,
  locked,
  onAddCloseUp,
  onCancel,
  onRemove,
  onSave,
  refusal,
}: {
  /** The panel name, or the coordinate's body-area label. Read-only. */
  area: string | null;
  busy: boolean;
  canAddCloseUp: boolean;
  /** Why the close-up affordance is absent, when it is. */
  closeUpNotice: string | null;
  editing: boolean;
  initialCode: DamageCode | null;
  initialNote: string;
  locked: boolean;
  /** Save, then push the camera for this mark. Never a cached id: the parent
   *  reads the id back from the session the repository returned. */
  onAddCloseUp: (draft: ConditionMarkDraft) => void;
  onCancel: () => void;
  onRemove: () => void;
  onSave: (draft: ConditionMarkDraft) => void;
  refusal: string | null;
}) {
  const palette = useMobilePalette();
  const [code, setCode] = useState<DamageCode | null>(initialCode);
  const [note, setNote] = useState(initialNote);
  const [showAllCodes, setShowAllCodes] = useState(initialCode === null);
  const { common, more } = conditionCodeOptions();
  // An existing mark whose code lives behind the fold has to be visible without
  // the driver hunting for it, so the fold opens when the current code is in it.
  const folded = initialCode !== null && !common.includes(initialCode);
  const codes = showAllCodes || folded ? [...common, ...more] : common;

  const draft = (): ConditionMarkDraft | null =>
    code ? { code, note: note.trim() === '' ? null : note.trim() } : null;

  const submit = (hand: (value: ConditionMarkDraft) => void) => () => {
    const value = draft();
    if (!value) return;
    hand(value);
  };

  return (
    <FieldFormSheet
      onClose={onCancel}
      subtitle={refusal ?? (area ? `Marking ${area}.` : 'Choose what it is.')}
      title={editing ? 'Edit condition mark' : 'Mark condition'}
      visible>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {area ? (
          // Read-only: the driver types nothing on the marked path either. The
          // label is a default for the free-text area column, not an input.
          <Text
            maxFontSizeMultiplier={2}
            style={[mobileTypography.body, { color: palette.ink }]}>
            {area}
          </Text>
        ) : null}

        <View accessibilityLabel="Condition type" style={styles.codes}>
          {codes.map((option) => {
            const selected = code === option;
            return (
              <FieldPressable
                accessibilityRole="radio"
                accessibilityState={{ selected, disabled: locked }}
                disabled={locked}
                key={option}
                onPress={() => setCode(option)}
                restColor={selected ? palette.selectedChip : palette.surfaceMuted}
                style={styles.code}>
                <Text
                  maxFontSizeMultiplier={1.8}
                  style={[
                    styles.codeText,
                    { color: selected ? palette.onSelectedChip : palette.muted },
                  ]}>
                  {DAMAGE_CODES[option]}
                </Text>
              </FieldPressable>
            );
          })}
        </View>

        {showAllCodes || folded ? null : (
          <FieldPressable
            accessibilityRole="button"
            disabled={locked}
            onPress={() => setShowAllCodes(true)}
            style={styles.more}>
            <Text
              maxFontSizeMultiplier={1.8}
              style={[styles.moreText, { color: palette.action }]}>
              More types
            </Text>
          </FieldPressable>
        )}

        <FieldTextInput
          // No autofocus: the whole flow is four taps and zero characters
          // unless the driver chooses otherwise.
          editable={!locked}
          label="Note (optional)"
          multiline
          onChangeText={setNote}
          value={note}
        />

        {locked ? null : canAddCloseUp ? (
          <FieldAction
            disabled={busy || !code}
            haptic="selection"
            label="Add close-up photo"
            onPress={submit(onAddCloseUp)}
            tone="secondary"
          />
        ) : closeUpNotice ? (
          // A close-up is optional, so the cap drops the affordance and keeps
          // the mark. Refusing the whole observation because an optional extra
          // will not fit is the wrong trade.
          <Text
            maxFontSizeMultiplier={2}
            style={[mobileTypography.body, { color: palette.muted }]}>
            {closeUpNotice}
          </Text>
        ) : null}

        <View style={styles.actions}>
          <FieldAction haptic="selection" label="Cancel" onPress={onCancel} tone="secondary" />
          <FieldAction
            disabled={locked || busy || !code}
            haptic="confirmation"
            label="Save"
            onPress={submit(onSave)}
          />
        </View>

        {editing && !locked ? (
          // Quiet on purpose: Save is the prominent action on this sheet, so
          // this stays visually subordinate below it. "Quiet" is a fill
          // choice, not a legibility one — this is still a real destructive
          // BUTTON (a filled tap target with `bodyStrong` text), not a bare
          // text row that reads like "More types" above.
          <FieldPressable
            accessibilityRole="button"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            onPress={() => {
              void triggerFieldHaptic('rejection');
              onRemove();
            }}
            // No deeper danger tint exists in the palette to press INTO, so
            // pressed falls back to `FieldPressable`'s default opacity dim
            // of `dangerSoft` itself.
            restColor={busy ? palette.surfaceMuted : palette.dangerSoft}
            style={styles.remove}>
            <Text
              maxFontSizeMultiplier={1.8}
              style={[
                styles.removeText,
                { color: busy ? palette.faint : palette.dangerInk },
              ]}>
              Remove this mark
            </Text>
          </FieldPressable>
        ) : null}
      </ScrollView>
    </FieldFormSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 14, paddingBottom: 24 },
  codes: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  code: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
  },
  codeText: { ...mobileTypography.label },
  more: { minHeight: 44, justifyContent: 'center' },
  moreText: { ...mobileTypography.label },
  actions: { flexDirection: 'row', gap: 10 },
  remove: {
    minHeight: 48,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 14,
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
  },
  removeText: { ...mobileTypography.bodyStrong },
});
