import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { ptiReportContextSchema } from '@billingclerk/shared/pti-policy-contract';
import { generateClientMutationId, type PtiTemplate, type PtiType } from './pti-domain';
import {
  discardAbandonedPtiDraft,
  restampPtiDraftShiftDay,
  startOverStalePtiDraft,
  listAllPtiCommands,
  listAllPtiDrafts,
  listDraftCommands,
  loadDraftByKey,
  loadDraftForSync,
  loadLastAcknowledgedPti,
  startDraft,
  subscribePtiStore,
  type PtiCommand,
  type PtiDraft,
} from './pti-repository';
import { judgePtiDraftShiftDay, shouldAutoStartPtiDraft } from './pti-draft-lifetime';
import { requestedPtiEquipmentChanged } from './pti-draft-equipment';
import { resolveServerHasRowForShift } from './pti-reconcile';
import { pendingPtiSubmission, type PtiPendingSubmission } from './pti-today-row';
import type { PtiEquipmentOption } from './pti-schemas';
import { usePtiToday } from './use-pti';

export type PtiSubmissionState =
  | 'not-queued'
  | 'saved-on-device'
  | 'syncing'
  | 'needs-attention'
  /** The submit was CANCELLED — the driver discarded it, or the reconcile
   *  proved it can never be accepted (shift window closed, or the server
   *  already holds the row). Never `acknowledged`: this screen must not tell a
   *  driver the server confirmed an inspection it did not. */
  | 'cleared'
  | 'acknowledged';

export interface UsePtiDraftResult {
  requireDefectPhoto: boolean;
  template: PtiTemplate | null;
  draft: PtiDraft | null;
  equipmentOptions: PtiEquipmentOption[];
  startWithEquipment: (optionId: string) => Promise<void>;
  ready: boolean;
  /** The LOCAL draft query has answered. Distinct from `todayLoading`, which
   *  also waits on the server: a screen that has to tell "still loading" from
   *  "there is genuinely nothing here" needs the local answer on its own. */
  hydrated: boolean;
  todayLoading: boolean;
  todayError: Error | null;
  alreadyCompletedOnServer: boolean;
  /**
   * Ask the SERVER, right now, whether it already holds this shift's
   * inspection — for the one decision where a stale cached answer destroys
   * evidence. Fails closed to `true`. See `resolveServerHasRowForShift`.
   */
  confirmServerHasRowForShift: () => Promise<boolean>;
  submissionState: PtiSubmissionState;
  submissionError: string | null;
  /**
   * The failing command's machine-readable code, so a screen can tell WHOSE
   * fault the refusal was. `client_error` (C-74) means the request never left
   * this phone: telling that driver to check their connection sends them
   * looking for a problem they do not have.
   */
  submissionErrorCode: string | null;
  /** WHEN this type was last acknowledged by the server, surviving the draft's
   *  own deletion — see `PtiStore.lastAcknowledged`. Null if never, in this
   *  install's memory. Read by the success screen so "Logged on the server"
   *  can outlive `discardDraftIfFullySynced` collecting the draft it was
   *  about (D-2026-0909-10). */
  lastAcknowledgedAt: string | null;
  /**
   * An UNSIGNED draft that holds work and whose shift day has passed
   * (`judgePtiDraftShiftDay` → `stale`). Only an entry screen with
   * `replaceAbandoned` sees this, and it renders the driver's choice instead
   * of the checklist: the draft is never deleted or re-dated behind their back.
   */
  shiftDayConflict: PtiShiftDayConflict | null;
  /** The driver's "Continue as today's inspection" — re-dates the draft, keeps
   *  every answer and photo, clears the signature and prior-report certification
   *  that named the old day. */
  continueAsToday: () => Promise<void>;
  /** The driver's "Start over" — deletes the stale draft and its evidence; the
   *  auto-start then mints today's. */
  startOver: () => Promise<void>;
}

export interface PtiShiftDayConflict {
  /** YYYY-MM-DD, the day the draft was minted for. */
  draftShiftDate: string;
  /** YYYY-MM-DD, the server's current shift day. */
  todayShiftDate: string;
  /** What "Start over" would delete — named to the driver before they confirm. */
  answers: number;
  photos: number;
  signed: boolean;
}

const EMPTY_COMMANDS: PtiCommand[] = [];

function submissionState(
  draft: PtiDraft | null,
  commands: readonly PtiCommand[]
): { state: PtiSubmissionState; error: string | null; errorCode: string | null } {
  if (!draft?.completedAt) {
    return { state: 'not-queued', error: null, errorCode: null };
  }
  const submit = commands.find((command) => command.kind === 'submit-inspection');
  if (!submit || submit.status === 'queued' || submit.status === 'retryable') {
    return {
      state: 'saved-on-device',
      error: submit?.error ?? null,
      errorCode: submit?.errorCode ?? null,
    };
  }
  if (submit.status === 'syncing') {
    return { state: 'syncing', error: null, errorCode: null };
  }
  if (submit.status === 'blocked') {
    return {
      state: 'needs-attention',
      error: submit.error,
      errorCode: submit.errorCode,
    };
  }
  if (submit.status === 'cancelled') {
    return { state: 'cleared', error: null, errorCode: null };
  }
  return { state: 'acknowledged', error: null, errorCode: null };
}

/** Durable PTI draft + authoritative outbox state. A draft may begin only
 * after a real assigned equipment option is selected; one-option shifts are
 * auto-selected to avoid making a driver confirm information the system
 * already knows — but only for the screen the driver is standing on, and only
 * once the server's answer postdates the last acknowledgement
 * (`shouldAutoStartPtiDraft`, D-2026-0910-2). */
export function usePtiDraft(
  type: PtiType,
  options: {
    /**
     * Mint the single-rig draft when there is none. Pass the screen's LIVE
     * focus (`useScreenFocused`), not `true`: the walk screen stays mounted
     * under review → sign → success, and a constant here minted a phantom
     * draft 23–124 ms after every acknowledgement (D-2026-0910-2).
     */
    autoStartSingle?: boolean;
    /**
     * Judge an UNSIGNED draft from a past shift day (`judgePtiDraftShiftDay`):
     * an empty one is replaced, one holding work is put to the driver. Only
     * the entry screens — the walk and the 396.13 gate — say this, and they
     * pass their LIVE focus, not `true`: a blurred walk under review → sign →
     * success must never judge the draft the driver is about to sign
     * (D-2026-0910-3). The hook reports no draft while the store replaces an
     * empty one, so no screen renders or writes to it.
     */
    replaceAbandoned?: boolean;
    /**
     * Read RETIRED drafts too. Exactly one screen wants this: the success
     * screen, which must keep showing the acknowledged inspection (and its
     * photo progress) for as long as the driver is standing on it, while
     * every other surface has to treat the same draft as gone so the next
     * inspection can begin. See `PtiDraft.retiredAt`.
     */
    includeRetired?: boolean;
  } = {}
): UsePtiDraftResult {
  const includeRetired = options.includeRetired === true;
  const [startError, setStartError] = useState<Error | null>(null);
  const params = useLocalSearchParams<{ purpose?: string; operationKind?: string; operationId?: string; equipmentId?: string }>();
  const requestedContext = useMemo(() => {
    if (!params.purpose) return null;
    const parsed = ptiReportContextSchema.safeParse({ purpose: params.purpose, ...(params.operationKind && params.operationId ? { operation: { kind: params.operationKind, id: params.operationId } } : {}) });
    return parsed.success ? parsed.data : null;
  }, [params.purpose, params.operationKind, params.operationId]);
  const todayQuery = usePtiToday();
  const today = todayQuery.data?.data ?? null;
  const equipmentOptions = useMemo(() => (today?.equipmentOptions ?? []).filter((option) => !params.equipmentId || option.id === params.equipmentId), [today, params.equipmentId]);

  const localQuery = useQuery({
    // `includeRetired` is part of the KEY, not just the fetcher: two screens
    // mounted on the same type ask different questions, and sharing one cache
    // entry would let the success screen's answer (a retired draft) leak into
    // the checklist, which is the redirect trap this change exists to kill.
    queryKey: ['pti', 'local-draft', type, includeRetired],
    queryFn: async () => {
      const [draft, commands, lastAcknowledgedAt] = await Promise.all([
        includeRetired ? loadDraftForSync(type) : loadDraftByKey(type),
        listDraftCommands(type),
        loadLastAcknowledgedPti(type),
      ]);
      return { draft, commands, lastAcknowledgedAt };
    },
    networkMode: 'always',
    staleTime: Infinity,
  });
  const refreshLocal = localQuery.refetch;
  const hydrated = localQuery.isSuccess;
  const storedDraft = localQuery.data?.draft ?? null;
  const reportContext = requestedContext ?? storedDraft?.reportContext ?? { purpose: 'routine' as const };
  const alreadyCompletedOnServer = reportContext.purpose === 'routine' && (today?.policy
    ? equipmentOptions.length > 0 && equipmentOptions.every((option) => Boolean(option.routine?.inspectionId))
    : Boolean(today?.today[type === 'PreTrip' ? 'preTrip' : 'postTrip'].completed));
  const commands = localQuery.data?.commands ?? EMPTY_COMMANDS;
  const lastAcknowledgedAt = localQuery.data?.lastAcknowledgedAt ?? null;

  useEffect(() => {
    return subscribePtiStore(() => void refreshLocal());
  }, [refreshLocal]);

  // The shift-day verdict, judged only on a focused entry screen and only
  // against a LIVE server answer — see `judgePtiDraftShiftDay` for the four
  // outcomes and why a cached answer may not retire driver work.
  const entry = options.replaceAbandoned === true;
  const shiftTruth = useMemo(
    () =>
      todayQuery.data
        ? { shiftDate: todayQuery.data.data.shiftDate, fromCache: todayQuery.data.fromCache }
        : null,
    [todayQuery.data]
  );
  const verdict =
    entry && storedDraft !== null
      ? judgePtiDraftShiftDay({ draft: storedDraft, today: shiftTruth, now: new Date() })
      : 'current';

  // An ABANDONED (empty) draft is masked, not shown: the screen sees "no
  // draft" from the render it is judged in, so nothing renders it or writes a
  // zone timing into it while the store replaces it. A discard the store
  // refuses (the draft changed under the judgement) drops the mask for THAT
  // identity, so the driver is never left on "Loading" with a draft the store
  // still holds.
  const [refusedIdentity, setRefusedIdentity] = useState<string | null>(null);
  const identity =
    storedDraft !== null ? `${storedDraft.startedAt}|${storedDraft.updatedAt}` : null;
  const abandoned = verdict === 'abandoned' && identity !== refusedIdentity;
  const contextChanged = Boolean(requestedContext && storedDraft && (JSON.stringify(requestedContext) !== JSON.stringify(storedDraft.reportContext ?? { purpose: 'routine' }) || (storedDraft.completedAt && storedDraft.shiftDate !== today?.shiftDate)));
  const equipmentChanged = requestedPtiEquipmentChanged(storedDraft, params.equipmentId, today?.equipmentOptions ?? null);
  const draft = abandoned || contextChanged || equipmentChanged ? null : storedDraft;

  // Declared BEFORE the auto-start effect on purpose: `mutateStore` runs
  // mutations in call order, so the discard is applied before the fresh draft
  // is minted in the same commit. Idempotent — the store checks the judged
  // identity and re-reads emptiness, so a second run finds nothing to delete.
  useEffect(() => {
    if (!abandoned || storedDraft === null) return;
    const judged = {
      shiftDate: storedDraft.shiftDate,
      startedAt: storedDraft.startedAt,
      updatedAt: storedDraft.updatedAt,
    };
    const judgedIdentity = `${judged.startedAt}|${judged.updatedAt}`;
    void discardAbandonedPtiDraft(storedDraft.key, judged).then(
      (discarded) => {
        if (!discarded) setRefusedIdentity(judgedIdentity);
      },
      // A store write that throws is a refusal too: the draft is still there,
      // so the mask must drop rather than hold the screen on "Loading".
      () => setRefusedIdentity(judgedIdentity)
    );
  }, [abandoned, storedDraft]);

  // A STALE draft (past shift day, holds work) is the driver's to decide.
  const shiftDayConflict = useMemo<PtiShiftDayConflict | null>(
    () =>
      verdict === 'stale' && storedDraft !== null && shiftTruth !== null
        ? {
            draftShiftDate: storedDraft.shiftDate ?? shiftTruth.shiftDate,
            todayShiftDate: shiftTruth.shiftDate,
            answers: Object.keys(storedDraft.answers).length,
            photos: storedDraft.photos.length,
            signed: storedDraft.signatureUri !== null,
          }
        : null,
    [shiftTruth, storedDraft, verdict]
  );
  const continueAsToday = useCallback(async () => {
    if (storedDraft === null || shiftTruth === null) return;
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    await restampPtiDraftShiftDay(storedDraft.key, {
      shiftDate: shiftTruth.shiftDate,
      timeZone,
    });
  }, [shiftTruth, storedDraft]);
  const startOver = useCallback(async () => {
    if (storedDraft === null) return;
    await startOverStalePtiDraft(storedDraft.key);
  }, [storedDraft]);

  const startWithEquipment = useCallback(
    async (optionId: string) => {
      if (!today) throw new Error('PTI equipment has not loaded yet.');
      const option = today.equipmentOptions.find((candidate) => candidate.id === optionId);
      if (!option) throw new Error('That equipment is no longer available. Refresh PTI.');
      const timeZone = today.policy?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
      await startDraft(
        type,
        option.templateId,
        generateClientMutationId('pti'),
        {
          truckId: option.truckId,
          trailerId: option.trailerId,
          tripId: option.tripId,
          equipmentLabel: option.label,
          shiftDate: today.shiftDate,
          timeZone,
          reportContext: requestedContext ?? (today.policy ? { purpose: 'routine' } : undefined),
        }
      );
    },
    [today, type, requestedContext]
  );

  const focused = options.autoStartSingle === true;
  const todayFetchedAt = todayQuery.dataUpdatedAt;
  const todayFromCache = todayQuery.data?.fromCache ?? null;
  useEffect(() => {
    if (
      !shouldAutoStartPtiDraft({
        focused,
        hydrated,
        hasDraft: draft !== null,
        alreadyCompletedOnServer,
        equipmentOptionCount: equipmentOptions.length,
        todayFetchedAt,
        todayFromCache,
        lastAcknowledgedAt: reportContext.purpose === 'routine' ? lastAcknowledgedAt : null,
        now: Date.now(),
      })
    ) return;
    void startWithEquipment(equipmentOptions[0].id).then(() => setStartError(null), (cause: unknown) => setStartError(cause instanceof Error ? cause : new Error('The saved inspection could not be opened.')));
  }, [
    alreadyCompletedOnServer,
    draft,
    equipmentOptions,
    focused,
    hydrated,
    lastAcknowledgedAt,
    startWithEquipment,
    reportContext.purpose,
    todayFetchedAt,
    todayFromCache,
  ]);

  const template = useMemo(() => {
    if (!today) return null;
    if (draft) {
      return today.templates.find((candidate) => candidate.id === draft.templateId) ?? null;
    }
    if (equipmentOptions.length === 1) {
      return (
        today.templates.find(
          (candidate) => candidate.id === equipmentOptions[0].templateId
        ) ?? null
      );
    }
    return null;
  }, [draft, equipmentOptions, today]);

  const refetchToday = todayQuery.refetch;
  const confirmServerHasRowForShift = useCallback(async () => {
    try {
      const result = await refetchToday();
      return resolveServerHasRowForShift({
        status: result.status,
        fromCache: result.data?.fromCache ?? null,
        completed:
          result.data?.data.today[type === 'PreTrip' ? 'preTrip' : 'postTrip']
            .completed ?? null,
      });
    } catch {
      return true;
    }
  }, [refetchToday, type]);

  const submission = submissionState(draft, commands);

  return {
    template,
    draft,
    requireDefectPhoto: today?.requireDefectPhoto ?? true,
    equipmentOptions,
    startWithEquipment,
    ready: hydrated && draft !== null && template !== null,
    hydrated,
    todayLoading: todayQuery.isLoading || !hydrated,
    todayError: startError ?? todayQuery.error ?? localQuery.error,
    alreadyCompletedOnServer,
    confirmServerHasRowForShift,
    submissionState: submission.state,
    submissionErrorCode: submission.errorCode,
    submissionError: submission.error,
    lastAcknowledgedAt,
    shiftDayConflict,
    continueAsToday,
    startOver,
  };
}

export interface LocalPtiDraftTypes {
  /** Live drafts the driver can walk back into. */
  resumable: PtiType[];
  /**
   * Signed submissions this phone is still holding, by type — `'sending'` while
   * the outbox is working on them, `'not-sent'` once the server has refused.
   *
   * The Today row needs this and nothing else does: server truth still says the
   * inspection is not done (it isn't, on the server), so without the device's
   * own answer the row invites a driver who already signed to start again.
   */
  pending: Partial<Record<PtiType, PtiPendingSubmission>>;
  /**
   * Signed inspections the server never received and never can (their shift day
   * closed while the submit was refused). Retired, so they block nothing — but
   * they must be VISIBLE, because the row on this phone is the only copy that
   * exists anywhere and only the driver may delete it. See `PtiDraft.unfiledAt`.
   */
  unfiled: PtiType[];
}

const EMPTY_LOCAL_DRAFT_TYPES: LocalPtiDraftTypes = {
  resumable: [],
  pending: {},
  unfiled: [],
};

/**
 * What the device is holding for each PTI type.
 *
 * The Today card needs this and cannot use `usePtiDraft`: the type it cares
 * about is derived from the server answer, and a hook cannot be called
 * conditionally after that. One query over the whole store, refreshed by the
 * same store subscription, keeps the card's call unconditional — and it reads
 * ALL drafts rather than `loadDraftByKey`, which by design cannot see a retired
 * one at all.
 */
export function useLocalPtiDraftTypes(): LocalPtiDraftTypes {
  const query = useQuery({
    queryKey: ['pti', 'local-draft-types'],
    queryFn: async (): Promise<LocalPtiDraftTypes> => {
      const [drafts, commands] = await Promise.all([
        listAllPtiDrafts(),
        listAllPtiCommands(),
      ]);
      const pending: Partial<Record<PtiType, PtiPendingSubmission>> = {};
      for (const draft of drafts) {
        const state = pendingPtiSubmission({
          completedAt: draft.completedAt,
          retiredAt: draft.retiredAt,
          submitStatus:
            commands.find(
              (command) =>
                command.draftKey === draft.key &&
                command.kind === 'submit-inspection'
            )?.status ?? null,
        });
        if (state !== null) pending[draft.type] = state;
      }
      return {
        resumable: drafts
          .filter((draft) => draft.retiredAt === null)
          .map((draft) => draft.type),
        pending,
        unfiled: drafts
          .filter((draft) => draft.unfiledAt !== null)
          .map((draft) => draft.type),
      };
    },
    networkMode: 'always',
    staleTime: Infinity,
  });
  const refetch = query.refetch;
  useEffect(() => subscribePtiStore(() => void refetch()), [refetch]);
  return query.data ?? EMPTY_LOCAL_DRAFT_TYPES;
}
