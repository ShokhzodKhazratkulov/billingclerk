import { describe, expect, it } from 'vitest';
import { STOP_FEEDBACK_ANSWERS } from '@billingclerk/shared/mobile/stop-feedback-contract';
import {
  STOP_FEEDBACK_COPY,
  stopFeedbackContextLine,
} from './stop-feedback-copy';

/**
 * The Stop Feedback COPY contract.
 *
 * The sheet opens straight after a legal signature. Everything asserted here
 * is a property of what it says, not of how it is styled — the styling half
 * is pinned in `stop-feedback-sheet.guard.test.ts`, which reads the `.tsx`
 * this package has no renderer for.
 */
describe('the sheet is named for what it is', () => {
  it('has a noun for a title, in sentence case, and asks its question elsewhere', () => {
    expect(STOP_FEEDBACK_COPY.title).toBe('Stop feedback');
    expect(STOP_FEEDBACK_COPY.title).not.toContain('?');
    expect(STOP_FEEDBACK_COPY.title).not.toBe(
      STOP_FEEDBACK_COPY.title.toUpperCase()
    );
    // The question survives — as the label over the answers, never as the H1.
    expect(STOP_FEEDBACK_COPY.question).toBe('Did this stop go smoothly?');
    expect(STOP_FEEDBACK_COPY.question).not.toBe(STOP_FEEDBACK_COPY.title);
  });

  it('carries no paragraph justifying the question', () => {
    // "Your answer helps dispatch understand wait times, access, paperwork,
    // and the people at this location." — two lines arguing for a question
    // the driver can answer in one tap. Deleted, not reworded.
    const everySentence = JSON.stringify(STOP_FEEDBACK_COPY);
    expect(everySentence).not.toMatch(/helps dispatch|Your answer/i);
    expect(everySentence).not.toMatch(/SIGNED/);
  });

  it('takes the answers off the wire rather than restating them', () => {
    // A second literal list here is how "Yes"/"No" drifts from what the
    // server's `z.enum` accepts.
    expect(STOP_FEEDBACK_COPY.answers).toBe(STOP_FEEDBACK_ANSWERS);
  });

  it('keeps the two real notes hints, and the sensitive-data warning', () => {
    expect(STOP_FEEDBACK_COPY.notesHint('No')).toMatch(/access, wait time/);
    expect(STOP_FEEDBACK_COPY.notesHint(null)).toMatch(
      /Do not enter sensitive personal information/
    );
    expect(STOP_FEEDBACK_COPY.notesPlaceholder('No')).toBe(
      'What should dispatch know?'
    );
  });

  it('names the primary and the quiet way out', () => {
    expect(STOP_FEEDBACK_COPY.submit).toBe('Send feedback');
    expect(STOP_FEEDBACK_COPY.skip).toBe('Skip');
  });

  it('says the leg as one plain word', () => {
    // It replaced a filled blue `arrow.down.circle.fill` glyph sitting on a
    // row nobody can tap — blue is the one thing to tap (spec §4).
    expect(STOP_FEEDBACK_COPY.phaseWord('Delivery')).toBe('Delivery');
    expect(STOP_FEEDBACK_COPY.phaseWord('Pickup')).toBe('Pickup');
  });
});

describe('the context line under the place', () => {
  it('joins the load and the signer', () => {
    expect(stopFeedbackContextLine('BC-10482', 'Jordan Era')).toBe(
      'BC-10482 · Jordan Era'
    );
  });

  it('never renders a stray separator when one half is missing', () => {
    expect(stopFeedbackContextLine('BC-10482', null)).toBe('BC-10482');
    expect(stopFeedbackContextLine(null, 'Jordan Era')).toBe('Jordan Era');
    expect(stopFeedbackContextLine(null, null)).toBeNull();
    expect(stopFeedbackContextLine('   ', null)).toBeNull();
  });
});
