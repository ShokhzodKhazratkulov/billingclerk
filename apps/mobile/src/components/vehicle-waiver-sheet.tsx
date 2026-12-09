import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  ChoiceChipGroup,
  FieldAction,
  FieldFormSheet,
  FieldTextInput,
  mobileRadius,
  mobileTypography,
  useMobilePalette,
} from '@/design';
import type { MobileLoad, MobileVehicleException } from '@/domain/types';

/**
 * The office half of the absent-vehicle exit.
 *
 * A driver can report that a car is not at the facility, but only an office
 * role may release the load from the evidence it owes for that car — a missing
 * vehicle is a custody failure and the specification forbids overriding those
 * locally. Without this surface the waiver would exist only as an API, which is
 * the same half-feature (defect class C-26) the whole change was written to
 * remove: the driver would report into silence and the load would still be
 * unfinishable.
 *
 * Releasing is audited and reversible. A car reported missing is often simply
 * in the wrong row, so when it turns up the office restores the obligation here
 * and the load owes its evidence again.
 */
const WAIVE_REASONS = [
  'Proceed without this vehicle',
  'Moving to a later load',
  'Customer will collect it',
  'Other',
] as const;

export function VehicleWaiverSheet({
  disabled,
  exceptions,
  load,
  onClose,
  onRestore,
  onWaive,
  visible,
}: {
  disabled: boolean;
  exceptions: MobileVehicleException[];
  load: MobileLoad | null;
  onClose: () => void;
  /** Put the evidence obligation back when the car turns up. */
  onRestore: (exceptionId: string, reason: string) => Promise<void>;
  onWaive: (exceptionId: string, reason: string) => Promise<void>;
  visible: boolean;
}) {
  const palette = useMobilePalette();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reason, setReason] = useState<string>(WAIVE_REASONS[0]);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  const open = exceptions.filter((exception) => exception.waivedAt === null);
  const released = exceptions.filter((exception) => exception.waivedAt !== null);
  const active = open.find((exception) => exception.id === selectedId) ?? open[0] ?? null;
  // Releasing the only vehicle a load still owes leaves nothing to carry, and
  // the server refuses that load outright. Say so before the tap, not after.
  const owed = (load?.vehicles ?? []).filter(
    (vehicle) => (vehicle.exception?.waivedAt ?? null) === null
  );
  const lastOwed = owed.length === 1;

  return (
    <FieldFormSheet
      onClose={() => {
        setError(null);
        setNote('');
        setSelectedId(null);
        onClose();
      }}
      subtitle={
        active !== null && lastOwed
          ? 'This is the last vehicle the load still owes. Releasing it leaves nothing to pick up or deliver, and the driver will not be able to complete the load at all — cancel or reassign it instead.'
          : 'Releasing a vehicle lets the driver finish this load without evidence for it. The reason and your name are recorded, and you can restore it here if the car turns up.'
      }
      title={`Vehicles reported missing${load?.loadNumber ? ` · ${load.loadNumber}` : ''}`}
      visible={visible}>
      {released.map((exception) => (
        <View
          key={exception.id}
          style={[
            styles.released,
            { backgroundColor: palette.surfaceMuted, borderColor: palette.line },
          ]}>
          <Text maxFontSizeMultiplier={1.8} style={[styles.releasedText, { color: palette.muted }]}>
            {vehicleName(load, exception)} · released · {exception.waiveReason}
          </Text>
          <FieldAction
            disabled={disabled || working}
            haptic="selection"
            label="It turned up — restore it"
            onPress={() => {
              setError(null);
              setWorking(true);
              void onRestore(exception.id, 'Vehicle located')
                .catch((cause: unknown) =>
                  setError(
                    cause instanceof Error
                      ? cause.message
                      : 'The vehicle could not be restored.'
                  )
                )
                .finally(() => setWorking(false));
            }}
            tone="secondary"
          />
        </View>
      ))}
      {error ? (
        <Text
          accessibilityRole="alert"
          maxFontSizeMultiplier={1.9}
          style={[styles.error, { color: palette.dangerInk }]}>
          {error}
        </Text>
      ) : null}

      {active === null ? (
        <Text maxFontSizeMultiplier={1.9} style={[styles.empty, { color: palette.muted }]}>
          Nothing is waiting on you for this load.
        </Text>
      ) : (
        <>
          {open.length > 1 ? (
            <ChoiceChipGroup
              label="Vehicle"
              multiple={false}
              onChange={(values) => setSelectedId(values[0] ?? null)}
              options={open.map((exception) => ({
                label: vehicleName(load, exception),
                value: exception.id,
              }))}
              values={[active.id]}
            />
          ) : (
            <Text maxFontSizeMultiplier={1.9} style={[styles.subject, { color: palette.ink }]}>
              {vehicleName(load, active)} — {active.summary}
            </Text>
          )}
          <ChoiceChipGroup
            label="Reason"
            multiple={false}
            onChange={(values) => setReason(values[0] ?? WAIVE_REASONS[0])}
            options={WAIVE_REASONS.map((value) => ({ label: value, value }))}
            values={[reason]}
          />
          <FieldTextInput
            autoCorrect={false}
            hint="Optional. Recorded with the release."
            label="Note"
            maxLength={300}
            onChangeText={setNote}
            placeholder="Auction will release it on the next run"
            testID="waive-reason-note"
            value={note}
          />
          <FieldAction
            disabled={disabled || working}
            haptic="caution"
            label={working ? 'Releasing…' : 'Release from this load'}
            onPress={() => {
              const trimmed = note.trim();
              setError(null);
              setWorking(true);
              void onWaive(active.id, trimmed ? `${reason} — ${trimmed}` : reason)
                .then(() => {
                  setNote('');
                  setSelectedId(null);
                })
                .catch((cause: unknown) =>
                  setError(
                    cause instanceof Error
                      ? cause.message
                      : 'The release could not be recorded.'
                  )
                )
                .finally(() => setWorking(false));
            }}
            tone="destructive"
          />
        </>
      )}
    </FieldFormSheet>
  );
}

function vehicleName(load: MobileLoad | null, exception: MobileVehicleException): string {
  const vehicle = load?.vehicles.find((candidate) => candidate.id === exception.vehicleId);
  if (!vehicle) return 'Vehicle no longer on this load';
  const name = vehicle.vehicleInfo ?? 'Vehicle';
  return vehicle.vinLast6 ? `${name} · …${vehicle.vinLast6}` : name;
}

const styles = StyleSheet.create({
  released: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: mobileRadius.control,
    borderCurve: 'continuous',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  // Migrated to canonical roles (§F composition rebuild).
  releasedText: { ...mobileTypography.meta },
  subject: { ...mobileTypography.bodyStrong },
  empty: { ...mobileTypography.body },
  error: { ...mobileTypography.label },
});
