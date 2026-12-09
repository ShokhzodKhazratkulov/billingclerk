'use client';
import { Controller, useWatch, type Control, type FieldErrors } from 'react-hook-form';
import { Select } from 'antd';
import { Field, FieldControl, FieldLabel } from '@/components/kit/field';
import { Input } from '@/components/kit/input';
import type { LoadFormInput } from '@/lib/validation';
import { COLLECTION_INSTRUMENTS } from '@/lib/collection-method';
import { PaymentTermsField } from './payment-terms-field';
export function CollectionFields({ control, errors }: { control: Control<LoadFormInput>; errors: FieldErrors<LoadFormInput> }) {
  const method = useWatch({ control, name: 'paymentMethod' });
  return <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
    <Field error={errors.paymentMethod?.message}><FieldLabel>Payment method</FieldLabel><Controller name="paymentMethod" control={control} render={({ field }) => <FieldControl><Select {...field} value={field.value || undefined} placeholder="Select payment method…" className="w-full" aria-label="Payment method" options={[{ value: 'BILL', label: 'BILL — invoice / AR' }, { value: 'COP', label: 'COP — cash at pickup' }, { value: 'COD', label: 'COD — cash at delivery' }]} /></FieldControl>} /></Field>
    <PaymentTermsField control={control} error={errors.paymentTerms?.message} />
    {(method === 'COP' || method === 'COD') && <>
      <Field error={errors.collectionAmount?.message} description={method === 'COD' ? 'Leave blank only when the full load gross is due.' : 'Contractual amount due at pickup.'}><FieldLabel>Amount to collect ($)</FieldLabel><Controller control={control} name="collectionAmount" render={({ field }) => <FieldControl><Input {...field} value={field.value ?? ''} inputMode="decimal" /></FieldControl>} /></Field>
      <Field><FieldLabel>Payer</FieldLabel><Controller control={control} name="collectionPayer" render={({ field }) => <FieldControl><Input {...field} value={field.value ?? ''} placeholder="Person or business paying the driver" /></FieldControl>} /></Field>
      <Field><FieldLabel>Accepted instrument</FieldLabel><Controller control={control} name="collectionInstrument" render={({ field }) => <FieldControl><Select {...field} value={field.value || undefined} placeholder="Confirm with payer" aria-label="Accepted collection instrument" className="w-full" allowClear onChange={(value) => field.onChange(value ?? '')} options={COLLECTION_INSTRUMENTS.map((value) => ({ value, label: value.replaceAll('_', ' ') }))} /></FieldControl>} /></Field>
    </>}
  </div>;
}
