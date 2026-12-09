import type { MutableRefObject } from 'react';
import type { StopFeedbackAnswer } from '@billingclerk/shared/mobile/stop-feedback-contract';
import { platformDeviceName } from '@/lib/platform-copy';
import {
  dismissStopFeedback,
  queueStopFeedback,
  type DurableInspectionSession,
} from '@/inspection/repository';

interface InspectionFeedbackContext {
  session: DurableInspectionSession;
  sessionRef: MutableRefObject<DurableInspectionSession | null>;
  persistenceQueue: MutableRefObject<Promise<void>>;
  working: boolean;
  commitSession: (session: DurableInspectionSession) => void;
  refreshCommands: (key: string) => Promise<void>;
  syncCurrent: (
    session: DurableInspectionSession,
    manageWorking?: boolean
  ) => Promise<DurableInspectionSession>;
  refreshLoads: () => Promise<void>;
  onClose: () => void;
  setFeedbackVisible: (visible: boolean) => void;
  setMessage: (message: string | null) => void;
  setWorking: (working: boolean) => void;
}

export async function submitInspectionFeedback(
  input: InspectionFeedbackContext,
  answer: StopFeedbackAnswer,
  notes: string
) {
  input.setWorking(true);
  try {
    await input.persistenceQueue.current;
    let current = await queueStopFeedback(
      input.sessionRef.current ?? input.session,
      answer,
      notes
    );
    input.commitSession(current);
    await input.refreshCommands(current.key);
    input.setFeedbackVisible(false);
    current = await input.syncCurrent(current, false);
    input.setMessage(
      current.feedback.submittedAt
        ? 'Thank you. Your stop feedback was sent to dispatch.'
        : `Your feedback is saved on this ${platformDeviceName} and queued for reconnection.`
    );
    if (current.completedAt) await input.refreshLoads();
    setTimeout(input.onClose, 550);
  } catch (cause) {
    input.setMessage(
      cause instanceof Error
        ? cause.message
        : 'Your stop feedback could not be saved.'
    );
  } finally {
    input.setWorking(false);
  }
}

export async function skipInspectionFeedback(input: InspectionFeedbackContext) {
  if (input.working) return;
  input.setWorking(true);
  try {
    const current = await dismissStopFeedback(
      input.sessionRef.current ?? input.session
    );
    input.commitSession(current);
    input.setFeedbackVisible(false);
    setTimeout(input.onClose, 250);
  } catch (cause) {
    input.setMessage(
      cause instanceof Error
        ? cause.message
        : 'The feedback prompt could not be closed safely.'
    );
  } finally {
    input.setWorking(false);
  }
}
