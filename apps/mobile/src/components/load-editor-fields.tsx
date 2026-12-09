import { StyleSheet, Text, View, type TextInputProps } from 'react-native';
import {
  ChoiceChipGroup, FieldAction, FieldAlert, FieldPressable, FieldTextInput,
  SectionHeader, mobileLayout, mobileTypography, useMobilePalette,
} from '@/design';
import type { MobileDriver } from '@/domain/types';
import {
  emptyEditorVehicle,
  type LoadEditorErrors, type LoadEditorRecord, type LoadEditorResponse, type LoadEditorValues,
} from '@/lib/load-editor-contract';

interface Props {
  values: LoadEditorValues;
  errors: LoadEditorErrors;
  initial: LoadEditorRecord | null;
  customers: LoadEditorResponse['customers'];
  customersLoading: boolean;
  customersUnavailable: boolean;
  drivers: MobileDriver[];
  driversLoading: boolean;
  driversUnavailable: boolean;
  disabled: boolean;
  referenceLocked: boolean;
  onChange: <K extends keyof LoadEditorValues>(key: K, value: LoadEditorValues[K]) => void;
}

export function LoadEditorFields({
  values, errors, initial, customers, customersLoading, customersUnavailable,
  drivers, driversLoading, driversUnavailable, disabled, referenceLocked, onChange,
}: Props) {
  const palette = useMobilePalette();
  const text = (key: Exclude<keyof LoadEditorValues, 'vehicles'>, label: string, props: TextInputProps = {}) => (
    <FieldTextInput
      editable={!disabled}
      error={errors[key]}
      label={label}
      maxLength={key === 'specialInstructions' || key === 'additionalNotes' ? 2000 : 300}
      onChangeText={(value) => onChange(key, value as LoadEditorValues[typeof key])}
      value={values[key]}
      {...props}
    />
  );
  const activeDrivers = drivers.filter((driver) => driver.status === 'Active');
  const currentDriver = drivers.find((driver) => driver.id === values.driverId)?.name
    ?? (initial?.driverId === values.driverId ? initial.driver?.name : null);
  const selectedCustomer = customers.some((customer) => customer.name === values.customerName.trim());
  return (
    <>
      <SectionHeader accessibilityLayout title="Load and customer" />
      {text('loadNumber', 'Load or order reference', {
        editable: !disabled && !referenceLocked, maxLength: 120, autoCapitalize: 'characters',
      })}
      {referenceLocked ? <Text style={[styles.hint, { color: palette.muted }]}>Keep this reference while checking whether the load was saved.</Text> : null}
      {text('customerName', 'Customer or broker')}
      {customersUnavailable ? (
        <FieldAlert title="Customer search unavailable" detail="You can still enter the full customer name. The server checks it when you save." />
      ) : (
        <View style={styles.choices}>
          <Text style={[styles.hint, { color: palette.muted }]}>
            {customersLoading ? 'Searching customers…' : selectedCustomer ? 'Existing customer selected.' : 'Choose an existing customer, or enter the full name of a new customer.'}
          </Text>
          {!selectedCustomer && customers.slice(0, 8).map((customer) => (
            <FieldPressable
              accessibilityLabel={`Select ${customer.name}`}
              accessibilityRole="button"
              disabled={disabled}
              key={customer.id}
              onPress={() => onChange('customerName', customer.name)}
              restColor={palette.surface}
              style={styles.choice}>
              <Text style={[styles.choiceText, { color: palette.ink }]}>{customer.name}</Text>
            </FieldPressable>
          ))}
        </View>
      )}

      <SectionHeader accessibilityLayout title="Route" />
      {text('origin', 'Pickup city or location')}
      {text('originAddress', 'Pickup address')}
      {text('destination', 'Delivery city or location')}
      {text('destinationAddress', 'Delivery address')}
      <SectionHeader accessibilityLayout title="Schedule" detail="Dates use YYYY-MM-DD" />
      {text('pickupDate', 'Pickup date', { placeholder: 'YYYY-MM-DD', maxLength: 10, autoCapitalize: 'none', keyboardType: 'numbers-and-punctuation' })}
      {text('promisedDeliveryDate', 'Scheduled delivery date', { placeholder: 'YYYY-MM-DD', maxLength: 10, autoCapitalize: 'none', keyboardType: 'numbers-and-punctuation' })}
      {initial ? text('deliveryDate', 'Actual delivery date', { placeholder: 'YYYY-MM-DD', maxLength: 10, autoCapitalize: 'none', keyboardType: 'numbers-and-punctuation' }) : null}
      {text('distanceMiles', 'Distance in miles (optional)', { keyboardType: 'number-pad', maxLength: 5 })}

      <SectionHeader accessibilityLayout title="Vehicles" detail={`${values.vehicles.length} vehicle${values.vehicles.length === 1 ? '' : 's'}`} />
      {initial ? (
        <>
          <Text style={[styles.hint, { color: palette.muted }]}>Vehicle changes are available in Haulspan Command. Saving this form keeps these vehicles unchanged.</Text>
          {values.vehicles.length === 0 ? <Text style={[styles.hint, { color: palette.muted }]}>No vehicle details are available.</Text> : null}
          {values.vehicles.map((vehicle, index) => (
            <View key={initial.assignedVehicles[index].id} style={styles.vehicle}>
              <Text style={[styles.choiceText, { color: palette.ink }]}>{index + 1}. {vehicle.vehicleInfo || 'Vehicle'}</Text>
              <Text style={[styles.hint, { color: palette.muted }]}>{vehicle.rawVin || 'VIN not recorded'}</Text>
            </View>
          ))}
        </>
      ) : (
        <>
          {errors.vehicles ? <FieldAlert title="Check vehicle details" detail={errors.vehicles} /> : null}
          {values.vehicles.map((vehicle, index) => (
            <View key={index} style={styles.vehicle}>
              <Text style={[styles.choiceText, { color: palette.ink }]}>Vehicle {index + 1}</Text>
              {([
                ['vehicleInfo', 'Vehicle description', 300], ['rawVin', 'VIN', 40],
                ['vehicleColor', 'Color (optional)', 80], ['vehicleType', 'Vehicle type (optional)', 120],
              ] as const).map(([key, label, maxLength]) => (
                <FieldTextInput
                  autoCapitalize={key === 'rawVin' ? 'characters' : 'sentences'}
                  editable={!disabled}
                  key={key}
                  label={`${label} · vehicle ${index + 1}`}
                  maxLength={maxLength}
                  onChangeText={(value) => onChange('vehicles', values.vehicles.map((row, position) => position === index ? { ...row, [key]: value } : row))}
                  value={vehicle[key]}
                />
              ))}
              {values.vehicles.length > 1 ? <FieldAction disabled={disabled} label={`Remove vehicle ${index + 1}`} tone="secondary" onPress={() => onChange('vehicles', values.vehicles.filter((_, position) => position !== index))} /> : null}
            </View>
          ))}
          {values.vehicles.length < 12 ? <FieldAction disabled={disabled} label="Add another vehicle" tone="secondary" onPress={() => onChange('vehicles', [...values.vehicles, emptyEditorVehicle()])} /> : null}
        </>
      )}

      <SectionHeader accessibilityLayout title="Driver" />
      <Text style={[styles.choiceText, { color: palette.ink }]}>{values.driverId ? currentDriver ?? 'Assigned driver' : 'Unassigned'}</Text>
      {driversLoading || driversUnavailable ? (
        <Text style={[styles.hint, { color: palette.muted }]}>{driversLoading ? 'Loading drivers…' : 'Driver choices are unavailable. The current assignment is preserved.'}</Text>
      ) : (
        <ChoiceChipGroup
          disabled={disabled}
          label="Driver assignment"
          multiple={false}
          onChange={(next) => { if (!disabled) onChange('driverId', next[0] ?? ''); }}
          options={[{ label: 'Unassigned', value: '' }, ...activeDrivers.map((driver) => ({
            label: `${driver.name}${driver.availabilityStatus === 'OffDuty' ? ' · Off duty' : ''}`, value: driver.id,
          }))]}
          values={[values.driverId]}
        />
      )}
      <Text style={[styles.hint, { color: palette.muted }]}>The driver&apos;s profile supplies the truck and trailer. Existing work and settlement restrictions still apply.</Text>

      <SectionHeader accessibilityLayout title="Rate and payment" />
      {text('grossRate', 'Gross rate ($)', { keyboardType: 'decimal-pad', maxLength: 25 })}
      {text('driverPay', 'Driver pay ($)', { keyboardType: 'decimal-pad', maxLength: 25 })}
      <Text style={[styles.hint, { color: palette.muted }]}>For a driver with a company percentage, that profile determines the final driver pay. Check the saved load for the confirmed amount.</Text>
      {initial?.financials == null && initial ? <Text style={[styles.hint, { color: palette.muted }]}>No rate or pay is recorded. Leave both blank to preserve this, or enter both amounts.</Text> : null}
      <ChoiceChipGroup
        disabled={disabled}
        label="Payment method"
        multiple={false}
        onChange={(next) => { if (!disabled && next[0]) onChange('paymentMethod', next[0]); }}
        options={[{ label: 'Bill customer', value: 'BILL' }, { label: 'Collect at pickup', value: 'COP' }, { label: 'Collect at delivery', value: 'COD' }] as const}
        values={[values.paymentMethod]}
      />
      {values.paymentMethod !== 'BILL' ? (
        <>
          {text('collectionAmount', 'Amount to collect ($)', { keyboardType: 'decimal-pad', maxLength: 25 })}
          {text('collectionPayer', 'Who will pay?')}
          <ChoiceChipGroup
            disabled={disabled}
            label="Collection method"
            multiple={false}
            onChange={(next) => { if (!disabled) onChange('collectionInstrument', next[0] ?? ''); }}
            options={[{ label: 'Not specified', value: '' }, { label: 'Cash', value: 'cash' }, { label: 'Cashier’s check', value: 'cashiers_check' }, { label: 'Check', value: 'check' }, { label: 'Other', value: 'other' }]}
            values={[values.collectionInstrument]}
          />
          {errors.collectionInstrument ? <Text accessibilityRole="alert" style={[styles.hint, { color: palette.danger }]}>{errors.collectionInstrument}</Text> : null}
        </>
      ) : null}
      {text('paymentTerms', 'Payment terms (optional)', { placeholder: 'Net 30', maxLength: 120 })}
      <SectionHeader accessibilityLayout title="Instructions" />
      {text('specialInstructions', 'Special instructions', { multiline: true })}
      {initial ? text('additionalNotes', 'Office notes', { multiline: true }) : null}
    </>
  );
}

const styles = StyleSheet.create({
  hint: { ...mobileTypography.meta },
  choices: { gap: 6 },
  choice: { minHeight: mobileLayout.androidMinimumTouchTarget, justifyContent: 'center', paddingHorizontal: 12, paddingVertical: 10 },
  choiceText: { ...mobileTypography.body },
  vehicle: { gap: 12, paddingVertical: 8 },
});
