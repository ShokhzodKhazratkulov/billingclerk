/**
 * Submitting and skipping the Stop Feedback prompt.
 *
 * A plain factory over the screen's setters, NOT a hook — see below.
 *
 * Lifted out of `stop-workspace-screen.tsx` when the VIN gate pushed it past
 * this repository's 600-line ceiling. A SPLIT, not a bump — and these two are a
 * coherent pair: both write the same durable per-session rows, both own the
 * same `working` latch, and neither has anything to do with the vehicle list
 * the rest of that screen draws.
 *
 * Neither one SYNCS. The OfflineSyncProvider mounted at the app root already
 * drains every session's commands on reconnect and foreground — the same path
 * every photo and signature travels — so this screen never talks to the
 * workflow API of its own accord.
 */
import type { Dispatch, SetStateAction } from 'react';
import type { InspectionPhase } from '@/domain/types';
import type { StopFeedbackAnswer } from '@billingclerk/shared/mobile/stop-feedback-contract';
import { platformDeviceName } from '@/lib/platform-copy';
import {
  dismissStopFeedbackForStop,
  submitStopFeedbackForStop,
  type DurableInspectionSession,
} from '@/inspection/repository';

// NOT a hook, deliberately, and the name says so. It calls nothing from React
// and the screen builds it AFTER an early return — naming it `use*` made it a
// conditional hook call, which is a rules-of-hooks error and would have been a
// real ordering bug the day it started holding state.
export function stopFeedbackActions({
  loadId,
  manifestIds,
  phase,
  setFeedbackSessions,
  setFeedbackVisible,
  setFeedbackWorking,
  setMessage,
  working,
}: {
  loadId: string;
  manifestIds: string[];
  phase: InspectionPhase;
  setFeedbackSessions: Dispatch<SetStateAction<DurableInspectionSession[]>>;
  setFeedbackVisible: Dispatch<SetStateAction<boolean>>;
  setFeedbackWorking: Dispatch<SetStateAction<boolean>>;
  setMessage: Dispatch<SetStateAction<string | null>>;
  working: boolean;
}) {
  const submitStopFeedback = async (
    answer: StopFeedbackAnswer,
    notes: string
  ) => {
    setFeedbackWorking(true);
    try {
      const touched = await submitStopFeedbackForStop(
        loadId,
        phase,
        manifestIds,
        answer,
        notes
      );
      setFeedbackSessions((current) =>
        current.map(
          (session) => touched.find((next) => next.key === session.key) ?? session
        )
      );
      setFeedbackVisible(false);
      // Signal-neutral, matching STOP_WORKSPACE_COPY.onDevice and the capture
      // screen's "saved on this device" copy: durable is what actually
      // happened, and blaming reconnection here would be the same C-31 shape
      // finishMessage's old sentence had — false the moment the phone has a
      // bar, since what actually gates the send is the next sync pass, not
      // signal.
      setMessage(`Feedback saved on this ${platformDeviceName}. It sends with the next sync.`);
    } catch (cause) {
      setMessage(
        cause instanceof Error
          ? cause.message
          : 'Your stop feedback could not be saved.'
      );
    } finally {
      setFeedbackWorking(false);
    }
  };

  const skipStopFeedback = async () => {
    if (working) return;
    setFeedbackWorking(true);
    try {
      await dismissStopFeedbackForStop(loadId, phase, manifestIds);
      setFeedbackVisible(false);
    } catch (cause) {
      setMessage(
        cause instanceof Error
          ? cause.message
          : 'The feedback prompt could not be closed safely.'
      );
    } finally {
      setFeedbackWorking(false);
    }
  };

  return { submitStopFeedback, skipStopFeedback };
}
