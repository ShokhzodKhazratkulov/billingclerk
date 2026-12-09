/**
 * Every sentence the Stop Feedback sheet says.
 *
 * ZERO React and zero native imports, so the node suite can assert the COPY
 * CONTRACT directly rather than by grepping a `.tsx` it cannot render
 * (`apps/mobile` runs vitest with `environment: 'node'` and collects
 * `*.test.ts` only).
 *
 * The sheet this serves opens straight after a legal signature, inside an
 * evidence flow. It used to open with a green `checkmark.seal.fill` in a green
 * tinted tile, a green "DELIVERY SIGNED" overline, a question as the H1, and
 * two lines justifying why the question was being asked — the grammar of a
 * consumer satisfaction sticker, wearing the colour this app rations to
 * terminal-good. What it asks is worth asking; how it asked was borrowed from
 * a different product.
 */
import {
  STOP_FEEDBACK_ANSWERS,
  type StopFeedbackAnswer,
} from '@billingclerk/shared/mobile/stop-feedback-contract';

export const STOP_FEEDBACK_COPY = {
  /** The sheet is named for what it is, in sentence case. Not a question. */
  title: 'Stop feedback',
  /** The question is a field LABEL over the answers, not the headline. */
  question: 'Did this stop go smoothly?',
  /** The wire's own answer list — never a second copy of it here. */
  answers: STOP_FEEDBACK_ANSWERS,
  notesLabel: 'Notes',
  notesHint: (answer: StopFeedbackAnswer | null) =>
    answer === 'No'
      ? 'Optional: describe access, wait time, staff, paperwork, or another issue.'
      : 'Optional. Do not enter sensitive personal information.',
  notesPlaceholder: (answer: StopFeedbackAnswer | null) =>
    answer === 'No'
      ? 'What should dispatch know?'
      : 'Anything helpful about this stop?',
  submit: 'Send feedback',
  submitWorking: 'Saving…',
  skip: 'Skip',
  /** The leg, as a dot + word — never a filled glyph on a row nobody can tap. */
  phaseWord: (phase: 'Pickup' | 'Delivery') => phase,
} as const;

/**
 * The context line under the place: load number, then whoever signed.
 *
 * Composed here rather than in JSX so a stop with no load number and no signer
 * yet renders nothing at all instead of a stray separator.
 */
export function stopFeedbackContextLine(
  loadNumber: string | null,
  partyName: string | null
): string | null {
  const parts = [loadNumber, partyName].filter(
    (part): part is string => Boolean(part && part.trim())
  );
  return parts.length > 0 ? parts.join(' · ') : null;
}
