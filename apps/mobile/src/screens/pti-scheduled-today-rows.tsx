import { Fragment } from 'react';
import { useRouter } from 'expo-router';
import { ActionRow, FieldAlert } from '@/design';
import type { PtiTodayResponse } from '@/pti/pti-schemas';
import type { PtiType } from '@/pti/pti-domain';
import type { PtiPendingSubmission } from '@/pti/pti-today-row';
import { mobileRoutes } from '@/navigation/routes';

export function PtiScheduledTodayRows({ data, pending }: { data: PtiTodayResponse; pending: Partial<Record<PtiType, PtiPendingSubmission>> }) {
  const router = useRouter();
  return <Fragment>
    {data.operationTasks?.map((task) => <ActionRow key={`${task.operation.kind}:${task.operation.id}:${task.purpose}`} title={`${task.purpose === 'beforeLoading' ? 'Before loading' : 'After unloading'} · ${task.label}`} detail={task.locationRequired ? 'Saved report · location review needed' : task.officeExceptionRequired ? 'Original rig unavailable · ask dispatch for an exception' : 'Rig inspection for this operation'} exceptionWord={task.required ? 'Required' : null} onPress={() => task.inspectionId ? router.push({ pathname: '/pti/report', params: { id: task.inspectionId } }) : task.officeExceptionRequired || !task.equipmentId ? router.push(mobileRoutes.inbox) : router.push({ pathname: '/pti/[type]', params: { type: task.purpose === 'afterUnloading' ? 'PostTrip' : 'PreTrip', purpose: task.purpose, operationKind: task.operation.kind, operationId: task.operation.id, equipmentId: task.equipmentId } })} />)}
    {data.equipmentOptions.length === 0 ? <FieldAlert title="Rig assignment required" detail="Dispatch must assign an active rig before starting an inspection. Contact dispatch in Inbox for assignment or inspection exceptions." /> : null}
    <ActionRow title="Inspection history" detail={Object.values(pending).some(Boolean) ? 'Review sending status or reports needing attention' : 'View reports, resume drafts or manage archived inspections'} onPress={() => router.push('/pti/history')} />
    {data.equipmentOptions.map((option) => {
      const routine = option.routine;
      const complete = Boolean(routine?.inspectionId);
      const time = routine?.completedAt ? new Date(routine.completedAt).toLocaleString(undefined, { timeZone: data.policy?.timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
      return <Fragment key={option.id}>
        <ActionRow
          title={complete ? `Inspection complete · ${option.label}` : `Rig inspection · ${option.label}`}
          detail={complete ? `${time} · View report${routine?.locationRequired ? ' · Location review needed' : ''}` : routine?.required ? 'Required by your carrier' : 'Optional · once per scheduled period'}
          exceptionWord={!complete && routine?.required ? 'Due' : null}
          onPress={() => complete && routine?.inspectionId
            ? router.push({ pathname: '/pti/report', params: { id: routine.inspectionId } })
            : router.push({ pathname: '/pti/[type]', params: { type: 'PreTrip', purpose: 'routine', equipmentId: option.id } })}
        />
        <ActionRow title="Report a new defect" detail={option.label} onPress={() => router.push({ pathname: '/pti/[type]', params: { type: 'PreTrip', purpose: 'newDefect', equipmentId: option.id } })} />
        <ActionRow title="Additional rig inspection" detail="Changed equipment or inspection after repair" onPress={() => router.push({ pathname: '/pti/additional', params: { equipmentId: option.id } })} />
      </Fragment>;
    })}
  </Fragment>;
}
