import { isPtiPhotoRepairReason, reopenPtiForMissingPhotos } from '@/pti/pti-photo-recovery';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  ActionRow,
  FieldAction,
  FieldAlert,
  FieldScreen,
  StatusIndicator,
  mobileLayout,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import { defectSummary, type PtiType } from '@/pti/pti-domain';
import {
  discardDraftIfFullySynced,
  discardRefusedDraft,
} from '@/pti/pti-repository';
import { ptiSuccessEmptyCopy } from '@/pti/pti-success-copy';
import { syncPtiDraft } from '@/pti/pti-sync';
import { usePtiDraft } from '@/pti/use-pti-draft';
import { useInvalidatePti } from '@/pti/use-pti';
import { mobileRoutes, ptiChecklistRoute, ptiHistoryRoute } from '@/navigation/routes';
import { useApp } from '@/providers/app-provider';

export function PtiSuccessScreen({ type }: { type: PtiType }) {
  const router = useRouter();
  const palette = useMobilePalette();
  const { isDemo } = useApp();
  const {
    confirmServerHasRowForShift,
    draft,
    hydrated,
    lastAcknowledgedAt,
    submissionError,
    submissionErrorCode,
    submissionState,
    template,
  } = usePtiDraft(type, { includeRetired: true });
  const invalidatePti = useInvalidatePti();
  const [retrying, setRetrying] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [reopening, setReopening] = useState(false);
  const reopeningRef = useRef(false);

  useEffect(() => {
    if (submissionState === 'acknowledged') void invalidatePti();
  }, [invalidatePti, submissionState]);

  /**
   * THE ESCAPE HATCH (C-72).
   *
   * `discardRefusedDraft` refuses to delete when the server already holds this
   * shift's row — that case retires instead, which releases the driver without
   * destroying the only local copy of a record they can no longer see. The
   * refusal is not silent: it says so, and the driver leaves on Done.
   *
   * THE ANSWER IS RE-ASKED, never taken from the cached `today` this screen
   * already rendered (F3). The case that matters most here is a LOST
   * ACKNOWLEDGEMENT — the server filed the inspection and the response never
   * arrived — and the cached payload was very likely fetched before that
   * happened. Acting on it would delete the local evidence and let the next
   * attempt mint a second DVIR under a fresh `clientMutationId`.
   * `confirmServerHasRowForShift` fails closed to "there is a row".
   */
  const discardAndStartOver = async () => {
    setDiscarding(true);
    try {
      const outcome = await discardRefusedDraft(type, {
        serverHasRowForShift: await confirmServerHasRowForShift(),
      });
      await invalidatePti();
      if (outcome === 'retired') {
        setNotice(
          'This inspection is already on file with the server for today’s shift, so it was cleared from this phone rather than deleted.'
        );
        return;
      }
      router.dismissTo(mobileRoutes.today);
    } finally {
      setDiscarding(false);
    }
  };

  const discardRow = (
    <ActionRow
      disabled={reopening}
      isLast
      onPress={() => {
        if (!discarding && !reopeningRef.current) void discardAndStartOver();
      }}
      title={discarding ? 'Discarding…' : 'Discard and start over'}
    />
  );

  // THE DEAD END THIS REPLACES.
  //
  // This guard used to render one muted line — "Loading saved inspection…" —
  // and NO controls, for every reason it could fail, forever. Two of those
  // reasons are ordinary: the local query has not answered yet, and the draft
  // has been collected because the inspection is finished with. One is the
  // trap: a draft that is still here but whose checklist has dropped out of
  // the cached `today` response (the trip ended, the assignment changed), so
  // `template` is null and this screen can no longer describe the signed work
  // it is holding. Each of the three now says which one it is, and two of them
  // carry a way out (C-72).
  if (!draft || !template || !draft.completedAt) {
    if (!hydrated) {
      return (
        <FieldScreen contentContainerStyle={styles.content}>
          <Text maxFontSizeMultiplier={1.8} style={{ color: palette.muted }}>Loading saved inspection…</Text>
        </FieldScreen>
      );
    }
    const undescribable = draft !== null && draft.completedAt !== null;
    // The genuinely-empty case is not one sentence — right after an
    // acknowledged submit, the launch reconcile can collect the retired draft
    // while this very screen is still on it (its own `useEffect` invalidates
    // `today`, which is what the reconcile keys off), and "Nothing left to
    // send" told the driver their signed inspection had vanished
    // (D-2026-0909-10). `lastAcknowledgedAt` survives that collection.
    const emptyCopy = ptiSuccessEmptyCopy({
      type,
      lastAcknowledgedAt,
      now: new Date(),
    });
    return (
      <FieldScreen contentContainerStyle={styles.content}>
        <FieldAlert
          detail={
            undescribable
              ? 'This inspection is saved on this phone, but its checklist is no longer available to open. Discarding clears it so you can start a new inspection.'
              : emptyCopy.detail
          }
          title={undescribable ? 'Saved inspection cannot be opened' : emptyCopy.title}
          tone={undescribable ? 'danger' : 'info'}
        />
        {notice ? <FieldAlert detail={notice} title="Already on file" tone="info" /> : null}
        <FieldAction
          haptic="selection"
          label="Done"
          onPress={() => router.dismissTo(mobileRoutes.today)}
        />
        {undescribable ? (
          discardRow
        ) : (
          <ActionRow
            isLast
            onPress={() => router.push(ptiHistoryRoute())}
            title="View inspection history"
          />
        )}
      </FieldScreen>
    );
  }

  const defects = defectSummary(template, draft.answers);
  const acknowledged = submissionState === 'acknowledged';
  const needsAttention = submissionState === 'needs-attention';
  // THE SERVER NEVER SAW IT (C-74). `client_error` means the request could not
  // even be built on this phone, so every sentence about the server refusing
  // it, and every instruction to reconnect, would be false — and false in the
  // one direction that costs the driver time, sending them to look for signal
  // they already have.
  const missingPhotos = needsAttention && submissionErrorCode === 'photo_required';
  const photoRepair = needsAttention && isPtiPhotoRepairReason(submissionErrorCode);
  const localPhotoFault = needsAttention && submissionErrorCode === 'photo_preparation_required';
  const clientFault = needsAttention && submissionErrorCode === 'client_error';
  // A NAMED refusal the driver can act on. `invalid_prior_review` means the
  // 396.13 review this submission carries disagrees with the items in the same
  // request, which is a contradiction no retry can resolve — the generic
  // "reconnect and contact dispatch" would send the driver looking for signal
  // they already have. The submit re-derives the dispositions from today's
  // answers precisely so this cannot happen (F3); if it arrives anyway, the
  // record is unsalvageable and starting over is the honest instruction.
  const priorReviewMismatch =
    needsAttention && submissionErrorCode === 'invalid_prior_review';
  // A retryable SERVER refusal (a 5xx with a named reason, e.g. storage not
  // configured) is not an offline queue: the request left the phone and the
  // server answered. Telling an online driver to wait for their connection was
  // measured on the real-server gate — the server's own sentence was dropped
  // and "It will send when your connection returns" shown instead.
  const serverRetrying =
    submissionState === 'saved-on-device' &&
    submissionErrorCode !== null &&
    submissionErrorCode !== 'network_unreachable';
  const syncing = submissionState === 'syncing';
  // Status word, not a repeat of the Stack.Title ("Inspection logged") the
  // native header already carries (E5a) — a `StatusIndicator` dot+word, the
  // same idiom every other terminal-state row in the app uses.
  const cleared = submissionState === 'cleared';
  // Cancelled because the shift day closed on a submit the server never
  // accepted — the signed inspection exists here and nowhere else.
  const unfiled = cleared && draft.unfiledAt !== null;
  const statusWord = acknowledged
    ? 'Logged'
    : needsAttention
      ? 'Needs attention'
      : cleared
        ? (unfiled ? 'Not filed' : 'Cleared')
        : syncing
          ? 'Sending'
          : 'Saved on this phone';
  const statusTone =
    needsAttention || unfiled ? 'danger' : acknowledged ? 'success' : syncing ? 'info' : 'warning';
  // "Server confirmed." is a claim about the SERVER — demo settles
  // `acknowledged` locally, with no server behind it at all, so the same
  // claim there would be false (M-45). `isDemo` is the only thing that can
  // tell the two apart from this screen.
  const confirmedClause = isDemo ? 'Saved.' : 'Server confirmed.';
  const defectsText = defects.hasDefects
    ? `${defects.total} defect${defects.total === 1 ? '' : 's'}`
    : 'no defects';
  // A DOT compliance record does not need a stopwatch reading (E5c, deleted:
  // "Inspection completed in 14m 11s") — the clock time it happened plus the
  // defect count is the fact worth keeping, folded into one muted meta line.
  const completedTime = new Date(draft.completedAt).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
  const body = acknowledged
    ? `${completedTime} · ${defectsText} · ${confirmedClause}`
    : localPhotoFault
      ? 'This phone could not prepare the photos for sending. Your answers and original photos are still saved. Edit the photos, then sign again.'
    : missingPhotos
      ? 'A photo is required for each defect. Your answers and photos are still saved. Add the missing evidence, then sign again.'
    : clientFault
      ? 'This phone could not send the inspection, so the server never received it. Your signed work is still saved here.'
      : priorReviewMismatch
      ? 'The last-report review did not match today’s answers, so the server refused it. Discard and start over — your signed work is still saved on this phone until you do.'
      : needsAttention
      ? 'The server did not accept this inspection. Your signed work is still saved on this phone.'
      : unfiled
        ? 'This inspection was never filed on the server. Its shift day has passed, so it can no longer be sent.'
        : cleared
          ? 'This inspection was cleared from this phone. It will not be sent.'
          : syncing
        ? 'Sending. This is marked logged once the server confirms.'
        : serverRetrying
          ? `The server could not accept this inspection yet${submissionError ? `: ${submissionError}` : '.'} This phone keeps retrying; your signed work is saved here.`
          : 'You can leave this screen. It will send automatically when your connection returns.';

  const retry = async () => {
    setRetrying(true);
    try {
      await syncPtiDraft(
        type,
        (templateId) => (templateId === template.id ? template : null),
        { demo: isDemo }
      );
    } finally {
      setRetrying(false);
    }
  };

  const done = async () => {
    if (acknowledged) await discardDraftIfFullySynced(type);
    router.dismissTo(mobileRoutes.today);
  };

  return (
    <FieldScreen contentContainerStyle={styles.content}>
      {/* Flat composition (E5b): no `successSoft` hero slab, no solid-fill
          icon-in-circle — both banned idioms. A `StatusIndicator` dot+word
          carries the status colour (green only for the acknowledged/"Logged"
          case, per the terminal-good law), the equipment is the ink title
          (body opens with the object, §1), and everything else the old hero
          said — duration, defect count, the demo/server truth clause (M-45)
          — collapses into one muted meta line. */}
      <View accessibilityLiveRegion="polite" style={styles.hero}>
        <StatusIndicator label={statusWord} tone={statusTone} />
        <Text maxFontSizeMultiplier={1.6} style={[styles.title, { color: palette.ink }]}>
          {draft.equipmentLabel ?? 'Assigned equipment'}
        </Text>
        <Text
          maxFontSizeMultiplier={1.8}
          testID={acknowledged ? 'pti-server-confirmed' : undefined}
          style={[styles.body, { color: palette.muted }]}
        >
          {body}
        </Text>
      </View>

      {needsAttention ? (
        <FieldAlert
          detail={
            localPhotoFault
              ? (submissionError ?? 'Reopen the inspection to fix or replace the affected photos.')
              : clientFault
              ? `${submissionError ?? 'This inspection could not be prepared for sending.'} This is a fault in the app, not your connection — tell dispatch, then discard and start over.`
              : priorReviewMismatch
                ? 'Your review of the last report no longer matches the answers in this inspection. Retrying cannot fix it — discard and start over, then run the inspection again.'
                : (submissionError ??
                  'Reconnect, refresh PTI, and contact dispatch if the issue remains.')
          }
          title={
            localPhotoFault
              ? 'Photos need attention'
              : clientFault
              ? 'This phone could not send it'
              : priorReviewMismatch
                ? 'The last-report review did not match'
                : 'Not logged on the server'
          }
          tone="danger"
        />
      ) : null}
      {notice ? <FieldAlert detail={notice} title="Already on file" tone="info" /> : null}

      {recoveryError ? <FieldAlert title="Could not reopen inspection" detail={recoveryError} tone="danger" /> : null}
      {photoRepair ? (
        <ActionRow
          disabled={reopening}
          title={reopening ? 'Checking saved report…' : missingPhotos ? 'Add photos and sign again' : 'Edit photos and sign again'}
          onPress={() => {
            if (reopeningRef.current) return;
            reopeningRef.current = true;
            setReopening(true);
            setRecoveryError(null);
            void reopenPtiForMissingPhotos(type).then(async (outcome) => {
              if (outcome === 'reopened') { await invalidatePti(); router.replace(ptiChecklistRoute(type)); }
              else if (outcome === 'acknowledged') {
                setNotice('The server already has this inspection. Its original answers and signature were kept.');
                await invalidatePti();
              } else setRecoveryError('This inspection changed while reopening. Refresh PTI before trying again.');
            }).catch((cause: unknown) => setRecoveryError(cause instanceof Error ? cause.message : 'Could not reopen the saved inspection.'))
              .finally(() => { reopeningRef.current = false; setReopening(false); });
          }}
        />
      ) : null}

      {/* ONE primary (§5/S11): "Done" is the one thing every state of this
          screen can always do. Everything else — a retry that is not always
          available, a link to another screen — is a flat ActionRow. Streak
          AND the "0 / DEFECTS" stat cell are both deleted (M-45/S11, E5d):
          a gamification metric and a repeat of the meta line's own defect
          count have no place on a DOT compliance record. */}
      <FieldAction disabled={reopening} haptic="selection" label="Done" onPress={() => { if (!reopeningRef.current) void done(); }} />
      {!acknowledged && !needsAttention ? (
        <ActionRow
          isLast={!acknowledged}
          onPress={() => {
            if (!retrying && !syncing) void retry();
          }}
          title={retrying || syncing ? 'Sending…' : 'Send now'}
        />
      ) : null}
      {acknowledged ? (
        <ActionRow
          isLast
          onPress={() => router.push(ptiHistoryRoute())}
          title="View inspection history"
        />
      ) : null}
      {/* The one control that always ends the trap. A refused submit had
          exactly one button before this — "Done", which discarded nothing —
          so Today re-offered the inspection, the checklist redirected back
          here, and the loop closed on the driver (C-72). */}
      {needsAttention || unfiled ? discardRow : null}
    </FieldScreen>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: mobileLayout.screenGutter,
    paddingTop: 40,
    paddingBottom: mobileLayout.bottomClearance,
    gap: 24,
  },
  hero: { gap: 8, alignItems: 'flex-start' },
  title: { ...mobileTypography.title },
  // One muted meta line (E5b/d) — replaces the deleted duration sentence AND
  // the deleted "0 / DEFECTS" stat cell; the defect count and the demo/server
  // truth clause (M-45) both live here now.
  body: { ...mobileTypography.meta },
});
