import { useState } from 'react';
import {
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { StopFeedbackAnswer } from '@billingclerk/shared/mobile/stop-feedback-contract';
import { STOP_FEEDBACK_NOTES_MAX_LENGTH } from '@billingclerk/shared/mobile/stop-feedback-contract';
import {
  ActionRow,
  ChoiceChipGroup,
  FieldAction,
  FieldTextInput,
  KeyboardSafeView,
  mobileLayout,
  mobileSpacing,
  mobileTypography,
  StatusIndicator,
  triggerFieldHaptic,
  useMobilePalette,
} from '@/design';
import type { InspectionPhase } from '@/inspection/repository';
import {
  STOP_FEEDBACK_COPY,
  stopFeedbackContextLine,
} from './stop-feedback-copy';

/**
 * The Stop Feedback sheet — the app's grammar, inside the evidence flow.
 *
 * Every sentence it says lives in `stop-feedback-copy.ts` and is asserted in
 * node; this file draws them, out of the shared primitives and nothing else.
 * What it replaced: a green seal glyph in a green tinted tile, a green
 * "DELIVERY SIGNED" overline, the question as a 30pt H1, two lines explaining
 * why the question deserved answering, a filled blue circle on a row nobody
 * can tap, thumbs-up/exclamation tiles, and a "Send feedback" primary drawn
 * grey. Green is rationed to terminal-good, blue to the one thing to tap, and
 * a satisfaction sticker has no business being the loudest object on a screen
 * that follows a signature.
 */
export function StopFeedbackSheet({
  loadNumber,
  location,
  onSkip,
  onSubmit,
  partyName,
  phase,
  visible,
  working,
}: {
  loadNumber: string | null;
  location: string;
  onSkip: () => void;
  onSubmit: (answer: StopFeedbackAnswer, notes: string) => Promise<void>;
  partyName: string | null;
  phase: InspectionPhase;
  visible: boolean;
  working: boolean;
}) {
  const palette = useMobilePalette();
  const [answer, setAnswer] = useState<StopFeedbackAnswer | null>(null);
  const [notes, setNotes] = useState('');

  const submitDisabled = answer === null || working;
  const contextLine = stopFeedbackContextLine(loadNumber, partyName);

  return (
    <Modal
      animationType="slide"
      onRequestClose={onSkip}
      onShow={() => {
        setAnswer(null);
        setNotes('');
      }}
      presentationStyle="formSheet"
      visible={visible}>
      <KeyboardSafeView style={[styles.screen, { backgroundColor: palette.canvas }]}>
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled">
          <Text
            maxFontSizeMultiplier={1.5}
            style={[styles.title, { color: palette.ink }]}>
            {STOP_FEEDBACK_COPY.title}
          </Text>

          {/* The stop, as two flat lines on the canvas. The leg is a dot and
              a word — the app's status idiom — where a filled blue circle used
              to sit on a row that was never interactive. */}
          <View style={styles.context}>
            <StatusIndicator label={STOP_FEEDBACK_COPY.phaseWord(phase)} />
            <Text
              maxFontSizeMultiplier={1.8}
              numberOfLines={2}
              style={[styles.place, { color: palette.ink }]}>
              {location}
            </Text>
            {contextLine ? (
              <Text
                maxFontSizeMultiplier={2}
                numberOfLines={2}
                style={[styles.meta, { color: palette.muted }]}>
                {contextLine}
              </Text>
            ) : null}
          </View>

          {/* The question is a LABEL over two achromatic chips at `control`
              radius — the same `selectedChip` idiom every other choice in the
              app uses. Not thumbs, not green-vs-amber tiles: a stop that went
              badly is not a "warning" and a stop that went fine is not a
              terminal good. */}
          <View style={styles.answers}>
            <Text
              maxFontSizeMultiplier={1.8}
              style={[styles.question, { color: palette.ink }]}>
              {STOP_FEEDBACK_COPY.question}
            </Text>
            <ChoiceChipGroup<StopFeedbackAnswer>
              label={STOP_FEEDBACK_COPY.question}
              multiple={false}
              onChange={(values) => {
                const next = values[0] ?? null;
                setAnswer(next);
                if (next) void triggerFieldHaptic('selection');
              }}
              options={STOP_FEEDBACK_COPY.answers.map(
                (option: StopFeedbackAnswer) => ({
                  label: option,
                  value: option,
                })
              )}
              values={answer ? [answer] : []}
            />
          </View>

          <FieldTextInput
            editable={!working}
            hint={STOP_FEEDBACK_COPY.notesHint(answer)}
            label={STOP_FEEDBACK_COPY.notesLabel}
            maxLength={STOP_FEEDBACK_NOTES_MAX_LENGTH}
            multiline
            onChangeText={setNotes}
            placeholder={STOP_FEEDBACK_COPY.notesPlaceholder(answer)}
            value={notes}
          />
        </ScrollView>

        {/* ONE primary, and it is a real one — the grey "Send feedback" slab
            was the sheet's own drawing of a button, disabled-looking whether
            or not it was. Skip is the quiet secondary beneath it, not a
            second slab beside it (spec §5). */}
        <View style={[styles.footer, { borderTopColor: palette.line }]}>
          <FieldAction
            disabled={submitDisabled}
            haptic="confirmation"
            label={
              working
                ? STOP_FEEDBACK_COPY.submitWorking
                : STOP_FEEDBACK_COPY.submit
            }
            onPress={() => {
              if (answer) void onSubmit(answer, notes);
            }}
          />
          <ActionRow
            disabled={working}
            isLast
            onPress={onSkip}
            title={STOP_FEEDBACK_COPY.skip}
            trailing="none"
          />
        </View>
      </KeyboardSafeView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: mobileSpacing[5],
    paddingBottom: mobileSpacing[6],
    gap: mobileLayout.sectionGap,
  },
  title: { ...mobileTypography.titleLarge },
  context: { gap: mobileSpacing[1] },
  place: { ...mobileTypography.bodyStrong },
  meta: { ...mobileTypography.meta },
  answers: { gap: mobileSpacing[2] },
  question: { ...mobileTypography.label },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: mobileSpacing[3],
    paddingBottom: mobileSpacing[4],
    gap: mobileSpacing[1],
  },
});
