import { useState } from 'react';
import {
  ChoiceChipGroup,
  FieldAction,
  FieldAlert,
  FieldFormSheet,
  FieldTextInput,
} from '@/design';
import { normalizeVin } from '@billingclerk/shared/p6/vehicle-contract';

/**
 * The surface that asks the driver to read a VIN off the car.
 *
 * WHAT THIS DOES NOT PROVE, ruled 2026-08-14: `validate-vin` is NOT proof by
 * observation. The driver can see the whole VIN one back-swipe away on the load
 * detail screen (`load-detail-screen.tsx:161`), and by the same ruling that put
 * it there. It is a typing check plus a server-side match against the assigned
 * vehicle — worth having, and not evidence that anyone walked up to the car.
 * Do not write "proof of observation" into this flow again without moving VIN
 * entry off a surface that prints the answer.
 *
 * What the module still buys, and why it is its own file: the expected VIN is
 * not on THIS screen, so validating is a deliberate act rather than a
 * pre-filled field the driver taps past — which is what the field used to be.
 * Inside a 500-line panel even that narrow rule was policed by three regexes,
 * which `const { vin: assigned } = load` walked straight through.
 *
 * The props below are the whole defence. This module never imports
 * `MobileLoad`/`MobileVehicle`, so the VIN has no type-level route in; and the
 * parent maps to these three fields rather than passing its vehicles through,
 * so it has no RUNTIME route in either — a `MobileVehicle[]` is assignable to
 * `VinCaptureChoice[]` and would still be carrying `rawVin` at runtime, where
 * one `JSON.stringify` would print all 17 characters with no type error.
 * `src/components/vin-capture-blindness.test.ts` enforces both halves.
 */
export interface VinCaptureChoice {
  id: string;
  vehicleInfo: string | null;
  /** The last six, which is how a yard names a car. Rendered through
   *  `.slice(-6)` below, so a longer value arriving in this slot — the shape a
   *  smuggled VIN would take — cannot reach the screen whole. */
  vinLast6: string | null;
}

export function VinCaptureSheet({
  choices,
  initialVehicleId,
  notice,
  onClose,
  onSubmit,
  visible,
  working,
}: {
  choices: readonly VinCaptureChoice[];
  initialVehicleId: string;
  /**
   * What the SERVER said about the last attempt, already worded for a driver.
   *
   * A sentence, never a status: the command it refers to has been retired, so
   * there is nothing syncing, nothing to retry and no attention state anywhere
   * else on the app. It sits above the field because this sheet is where the
   * driver answers it.
   *
   * A `string`, deliberately, and composed elsewhere. This module must stay
   * structurally incapable of reading a VIN (`vin-capture-blindness.test.ts`),
   * and taking the refusal payload here would give it a route to one.
   */
  notice?: string | null;
  onClose: () => void;
  onSubmit: (vin: string, vehicleId: string) => Promise<boolean>;
  visible: boolean;
  working: boolean;
}) {
  // Deliberately EMPTY. This field used to open prefilled with the expected VIN
  // from dispatch, so "validate" only ever compared the office's data with
  // itself: a driver could clear the check standing nowhere near the vehicle.
  // The proof has to come from reading the plate, so the driver types it.
  const [vin, setVin] = useState('');
  const [vehicleId, setVehicleId] = useState(initialVehicleId);
  // Same rule the server applies (`normalizeVin`), so a mistyped VIN is named
  // on the sheet instead of returning as an opaque "vin_missing" round trip.
  const vinError =
    vin.trim().length === 0 || normalizeVin(vin) !== null
      ? null
      : 'A VIN is 17 characters and never contains I, O or Q.';

  return (
    <FieldFormSheet
      onClose={onClose}
      subtitle="Read the VIN off the vehicle. The server checks it against the assigned vehicle; it is never filled in for you."
      title="Validate vehicle VIN"
      visible={visible}>
      {notice ? <FieldAlert detail="" title={notice} tone="warning" /> : null}
      {choices.length > 1 ? (
        <ChoiceChipGroup
          label="Assigned vehicle"
          multiple={false}
          onChange={(values) => setVehicleId(values[0] ?? '')}
          options={choices.map((choice, index) => ({
            label: [
              choice.vehicleInfo ?? `Vehicle ${index + 1}`,
              // Clamped, not trusted. The parent is supposed to send six
              // characters; if anything ever sends seventeen, this renders the
              // last six of them rather than the answer the driver is meant to
              // be reading off the car.
              choice.vinLast6 ? `…${choice.vinLast6.slice(-6)}` : null,
            ]
              .filter(Boolean)
              .join(' · '),
            value: choice.id,
          }))}
          values={vehicleId ? [vehicleId] : []}
        />
      ) : null}
      <FieldTextInput
        autoCapitalize="characters"
        autoCorrect={false}
        error={vinError ?? undefined}
        hint="17 characters, no I, O or Q."
        label="Observed VIN"
        maxLength={17}
        onChangeText={(next) => setVin(next.toUpperCase())}
        placeholder="Type the VIN you can see"
        testID="observed-vin"
        value={vin}
      />
      <FieldAction
        disabled={working || vinError !== null || vin.trim().length === 0}
        haptic="confirmation"
        label={working ? 'Validating…' : 'Validate VIN'}
        onPress={() => {
          void onSubmit(vin, vehicleId).then((succeeded) => {
            if (!succeeded) return;
            // Clear it: the next vehicle needs its own observation, and a
            // retained VIN is a prefill by another name.
            setVin('');
            onClose();
          });
        }}
      />
    </FieldFormSheet>
  );
}
