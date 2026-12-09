import { useState } from 'react';
import { FieldTextInput } from '@/design';
import {
  classifyOdometerInput,
  odometerRejectionMessage,
  parseOdometerInput,
} from '@/domain/odometer';
import type { DurableInspectionSession } from '@/inspection/repository';

/**
 * The odometer reading, validated where the driver is standing.
 *
 * The previous field ran `Number.isSafeInteger(parsed) ? parsed : null` on every
 * keystroke, so "12o,450" was stored as "no reading" without a word of
 * complaint, and the driver only learned the inspection had no odometer when
 * something downstream asked for one. Two things changed:
 *
 * 1. Unusable input is named on the spot and NOT persisted, so "not entered
 *    yet" and "entered something unreadable" stop being the same stored fact.
 * 2. The draft text is local state, so a rejected value stays on screen for the
 *    driver to correct instead of vanishing back to the last good reading.
 */
export function InspectionOdometerField({
  persist,
  session,
  setMessage,
}: {
  persist: (
    patch: Partial<DurableInspectionSession>
  ) => Promise<DurableInspectionSession>;
  session: DurableInspectionSession;
  setMessage: (message: string | null) => void;
}) {
  const [draft, setDraft] = useState(
    session.odometer === null ? '' : String(session.odometer)
  );
  const rejection = classifyOdometerInput(draft);

  return (
    <FieldTextInput
      accessibilityLabel="Odometer reading"
      error={rejection ? odometerRejectionMessage(rejection) : undefined}
      hint="Read it off the dash before you photograph it."
      keyboardType="number-pad"
      label="Odometer"
      onChangeText={(value) => {
        setDraft(value);
        if (classifyOdometerInput(value)) return;
        void persist({ odometer: parseOdometerInput(value) }).catch(
          (cause: unknown) =>
            setMessage(
              cause instanceof Error
                ? cause.message
                : 'Odometer could not be saved.'
            )
        );
      }}
      placeholder="Enter mileage"
      testID="inspection-odometer"
      value={draft}
    />
  );
}
