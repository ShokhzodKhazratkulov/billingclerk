/**
 * The observed-VIN gate the Stop Workspace puts in front of the first vehicle.
 *
 * Lifted out of `stop-workspace-screen.tsx` when that file crossed the 600-line
 * ceiling. A SPLIT, not a bump, and the seam is a real one: the screen decides
 * WHETHER the VIN is owed (from `model.vinRequired`, which reads the effective
 * state) and this owns what happens when it is.
 *
 * The sheet itself is `vin-capture-sheet.tsx` and is NOT redesigned here — its
 * copy and its deliberately empty field are owner-ruled. The field starts empty
 * because it once opened prefilled with dispatch's expected VIN, so "validate"
 * compared the office's data with itself and a driver could clear the check
 * standing nowhere near the vehicle.
 */
import { VinCaptureSheet } from '@/components/vin-capture-sheet';
import type { MobileLoad } from '@/domain/types';
import type { StopVehicleRow } from '@/screens/stop-workspace-contract';
import { useOfflineSync } from '@/providers/offline-sync-provider';

export function StopVinGate({
  load,
  notice,
  onCaptured,
  onClose,
  onError,
  pendingRow,
}: {
  load: MobileLoad;
  /**
   * The refusal the driver still owes an answer to, already a sentence.
   *
   * Derived by `vinRefusalNotice` from the RETIRED command, not from a live
   * queue row: a VIN the server refuses is not a sync failure, so it leaves no
   * blocked command, no attention state and no Sync chip behind it. The only
   * place it shows up is here, on the surface the driver retypes on.
   */
  notice: string | null;
  /** The row the driver was heading into, handed back so they continue there. */
  onCaptured: (row: StopVehicleRow | null) => void;
  onClose: () => void;
  onError: (message: string) => void;
  /** Non-null exactly while the VIN is owed and a vehicle has been tapped. */
  pendingRow: StopVehicleRow | null;
}) {
  const { queueWorkflow } = useOfflineSync();
  return (
    <VinCaptureSheet
      choices={load.vehicles.map((vehicle) => ({
        id: vehicle.id,
        vehicleInfo: vehicle.vehicleInfo,
        vinLast6: vehicle.vinLast6,
      }))}
      initialVehicleId={pendingRow?.vehicleId ?? load.vehicles[0]?.id ?? ''}
      key={pendingRow?.vehicleId ?? 'vin-gate'}
      notice={notice}
      onClose={onClose}
      onSubmit={async (vin, vehicleId) => {
        try {
          // DURABLE, like every other command this release routes through the
          // outbox: the write lands before any network attempt, so a VIN typed
          // in a yard with no signal is not lost. It resolves on the WRITE,
          // which is why the workspace reads the EFFECTIVE state — otherwise
          // the sheet would re-open on the very next vehicle.
          await queueWorkflow(load.id, 'validate-vin', {
            vin,
            ...(vehicleId ? { vehicleId } : {}),
            captureLocation: false,
          });
        } catch (cause) {
          onError(
            cause instanceof Error ? cause.message : 'That VIN could not be saved.'
          );
          return false;
        }
        onCaptured(pendingRow);
        return true;
      }}
      visible={pendingRow !== null}
      working={false}
    />
  );
}
