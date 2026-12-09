import { useState } from 'react';
import { Alert, Linking, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { canUpdateDispatchLoad } from '@billingclerk/shared/dispatch-week-signals';
import { ActionRow, FieldAction } from '@/design';
import type { MobileLoad } from '@/domain/types';
import { editLoadRoute, loadDocumentsRoute } from '@/navigation/routes';
import { useApp } from '@/providers/app-provider';
import { useOperations } from '@/lib/operations';
import { OperationsCommandSheet, type OperationsCommand } from './operations-command-sheet';
import { OfficeLoadStatusSheet } from './office-load-status-sheet';

/** Office commands share the same mutations as the Dispatch queue. */
export function OfficeLoadActions({ load }: { load: MobileLoad }) {
  const router = useRouter();
  const { profile, drivers, assignDriver, recordPhoneCheckin, operationsPending, isDemo } = useApp();
  const { reportException, isPending } = useOperations(profile);
  const [command, setCommand] = useState<OperationsCommand | null>(null);
  const [statusOpen, setStatusOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const canDispatch = profile.capabilities.includes('dispatch.manage');
  const pending = operationsPending || isPending;

  if (profile.role === 'driver' || profile.id === 'signed-out') return null;

  return (
    <View style={styles.actions}>
      {canUpdateDispatchLoad(profile.role) ? (
        <FieldAction label="Edit load" onPress={() => router.push(editLoadRoute(load.id))} />
      ) : null}
      <ActionRow title="Documents" detail="Rate confirmations, bills of lading, and evidence" onPress={() => router.push(loadDocumentsRoute(load.id))} />
      {!isDemo && canUpdateDispatchLoad(profile.role) ? (
        <ActionRow disabled={pending} title="Update status" onPress={() => setStatusOpen(true)} />
      ) : null}
      {canDispatch ? <ActionRow title={moreOpen ? 'Hide dispatch actions' : 'More dispatch actions'}
        detail="Assignment, check-ins, and issues" onPress={() => setMoreOpen((value) => !value)} /> : null}
      {canDispatch && moreOpen ? (
        <>
          <ActionRow
            disabled={pending}
            title={load.driver ? 'Reassign driver' : 'Assign driver'}
            onPress={() => setCommand({ mode: 'assign', load })}
          />
          {load.driver ? (
            <ActionRow disabled={pending} title="Log driver check-in"
              onPress={() => setCommand({ mode: 'checkin', load })} />
          ) : null}
          <ActionRow disabled={pending} title="Report issue"
            onPress={() => setCommand({ mode: 'exception', load })} />
        </>
      ) : null}
      {canDispatch && moreOpen && load.driver?.phone ? (
        <ActionRow title="Call driver" onPress={() => {
          void Linking.openURL(`tel:${load.driver?.phone}`).catch(() => {
            Alert.alert('Call unavailable', 'This device could not start the call.');
          });
        }} />
      ) : null}
      <OperationsCommandSheet
        command={command}
        disabled={pending}
        drivers={drivers}
        onAssign={async (driverId) => { if (command) await assignDriver(command.load.id, driverId); }}
        onClose={() => setCommand(null)}
        onReportException={async (input) => { if (command) await reportException({ ...input, loadId: command.load.id }); }}
        onSubmitCheckin={async (note) => { if (command) await recordPhoneCheckin(command.load.id, note); }}
      />
      {statusOpen ? <OfficeLoadStatusSheet key={`${profile.id}:${profile.organizationId}:${load.id}`} load={load} onClose={() => setStatusOpen(false)} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({ actions: { gap: 10 } });
