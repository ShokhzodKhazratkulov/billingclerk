import { useEffect } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { View } from 'react-native';
import { ActionRow, FieldAlert, confirmDeliberateAction, confirmDestructiveAction } from '@/design';
import { listAllPtiCommands, listAllPtiDrafts, resolvePtiOccurrenceConflict, startOverStalePtiDraft, subscribePtiStore } from '@/pti/pti-repository';
import { ptiDraftHoldsWork } from '@/pti/pti-draft-lifetime';
import { currentActorScope } from '@/lib/actor-scope';

export function PtiLocalReports() {
  const router = useRouter();
  const scope = currentActorScope();
  const query = useQuery({ queryKey: ['pti', 'local-report-history', scope?.orgId, scope?.userId], queryFn: async () => ({ drafts: await listAllPtiDrafts(), commands: await listAllPtiCommands() }), networkMode: 'always' });
  const resolution = useMutation({ mutationFn: async ({ key, id, action }: { key: string; id: string; action: 'retain' | 'discard' }) => {
    if (action === 'retain') await resolvePtiOccurrenceConflict(key, id);
    else if (!await startOverStalePtiDraft(key, id)) throw new Error('This inspection is no longer an unfinished draft. Reopen Inspection history.');
  } });
  const refetch = query.refetch;
  useEffect(() => subscribePtiStore(() => void refetch()), [refetch]);
  return <>{query.error ? <><FieldAlert title="Saved reports unavailable" detail={query.error.message} /><ActionRow title="Retry saved reports" onPress={() => { void refetch(); }} /></> : null}
  {resolution.error ? <FieldAlert title="Saved report was not changed" detail={resolution.error.message} /> : null}
  {query.data?.drafts.filter((draft) => !draft.inspectionId && (draft.completedAt !== null || (!draft.retiredAt && ptiDraftHoldsWork(draft)))).map((draft) => {
    const command = query.data?.commands.find((entry) => entry.draftKey === draft.key && entry.kind === 'submit-inspection');
    const unfinished = draft.completedAt === null;
    const canResolve = command?.status === 'blocked' && command.errorCode === 'occurrence_completed' && !draft.occurrenceConflictResolvedAt;
    return <View key={draft.key}>
      <ActionRow title={`${unfinished ? 'Unfinished inspection' : 'Saved on this phone'} · ${draft.equipmentLabel ?? 'Rig inspection'}`}
        detail={draft.occurrenceConflictResolvedAt ? 'Kept on this phone · will not be submitted. Your evidence is preserved.' : unfinished ? 'Resume this rig’s inspection, or discard it before choosing another rig.' : canResolve ? 'Another report completed this period. Review this report, then choose whether to stop retrying it.' : command?.error ?? 'Waiting for server confirmation'}
        onPress={() => unfinished ? router.push({ pathname: '/pti/[type]', params: { type: draft.type } }) : router.push({ pathname: '/pti/local-report', params: { draftKey: draft.key } })} />
      {canResolve ? <ActionRow title="Keep report and stop retrying" detail="Retains your evidence and no longer blocks sign-out" disabled={resolution.isPending} onPress={() => confirmDeliberateAction({
        title: 'Keep this report on this phone?', confirmLabel: 'Keep report and stop retrying',
        message: 'Another report already completes this inspection period. This report will not be submitted to dispatch. Its answers, signature and photos will remain in your inspection history on this phone.',
        onConfirm: () => resolution.mutate({ key: draft.key, id: draft.clientMutationId, action: 'retain' }),
      })} /> : null}
      {unfinished ? <ActionRow title="Discard unfinished inspection" tone="destructive" disabled={resolution.isPending} onPress={() => confirmDestructiveAction({
        title: `Discard inspection for ${draft.equipmentLabel ?? 'this rig'}?`, confirmLabel: 'Discard unfinished inspection',
        message: `This removes ${Object.keys(draft.answers).length} answers, ${draft.photos.length} photos${draft.signatureUri ? ' and the saved signature' : ''} from this phone. It has not been submitted. Then choose the new rig from Today.`,
        onConfirm: () => resolution.mutate({ key: draft.key, id: draft.clientMutationId, action: 'discard' }),
      })} /> : null}
    </View>;
  })}</>;
}
