"use client";

import * as React from "react";
import {
  prepareTripExperienceBatch,
  type TripExperienceEventDraft,
  useRecordTripExperienceEvents,
} from "./use-trip-experience-events";

/**
 * Product telemetry can measure the Trip experience, but it can never become
 * an operational dependency. Identity preparation or transport failure is
 * deliberately isolated from the dispatcher action that produced the event.
 */
export function useTripExperienceRecorder() {
  const { mutate } = useRecordTripExperienceEvents();
  return React.useCallback((drafts: TripExperienceEventDraft | TripExperienceEventDraft[]) => {
    try {
      mutate(prepareTripExperienceBatch(Array.isArray(drafts) ? drafts : [drafts]));
    } catch {
      // Browsers without secure UUID/session storage still get the full Trip
      // workflow; the measurement is optional and never rescued with weak ids.
    }
  }, [mutate]);
}
