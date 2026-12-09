import { Fragment } from 'react';
import { useRouter } from 'expo-router';
import { FieldAction, FieldAlert } from '@/design';
import { usePtiToday } from './use-pti';
import { ptiWorkGateAction } from './pti-work-gate';

export interface PtiWorkGateActionProps { reason?: unknown; detail?: unknown }

/** Mount beside the refused work action; the authoritative work gate stays intact. */
export function PtiWorkGateAction(props: PtiWorkGateActionProps) {
  return ptiWorkGateAction(props.reason, props.detail) ? <RecognizedPtiWorkGateAction {...props} /> : null;
}
function RecognizedPtiWorkGateAction({ reason, detail }: PtiWorkGateActionProps) {
  const router = useRouter();
  const today = usePtiToday();
  const action = ptiWorkGateAction(reason, detail, today.data?.fromCache ? undefined : today.data?.data);
  if (!action) return null;
  return <Fragment>
    <FieldAlert title="Rig inspection needs attention" detail={action.message} />
    <FieldAction label="Review required rig inspection" tone="secondary" onPress={() => router.push(action.destination)} />
  </Fragment>;
}
