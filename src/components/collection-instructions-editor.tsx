'use client';
import { useState } from 'react';
import { Input, Select } from 'antd';
import { useUpdateLoad, type Load } from '@/lib/hooks/use-loads';
import { collectionLabel, COLLECTION_INSTRUMENTS, isDriverCollectionMethod, type LoadPaymentMethod } from '@/lib/collection-method';
import { formatUSD, toCents } from '@/lib/money';
import { KitButton } from '@/components/kit/button';
import { toast } from '@/components/kit/toast';
export function CollectionInstructionsEditor({ load, disabled }: { load: Load; disabled: boolean }) {
  const [editing, setEditing] = useState(false);
  const [method, setMethod] = useState<LoadPaymentMethod>(load.paymentMethod);
  const [amount, setAmount] = useState('');
  const [payer, setPayer] = useState('');
  const [instrument, setInstrument] = useState<string | null>(null);
  const mutation = useUpdateLoad();
  const open = () => { setMethod(load.paymentMethod); setAmount(load.collectionAmountCents == null ? '' : (load.collectionAmountCents / 100).toFixed(2)); setPayer(load.collectionPayer ?? ''); setInstrument(load.collectionInstrument ?? null); setEditing(true); };
  const save = async () => {
    try {
      if (method === 'COP' && !amount.trim()) throw new Error('Enter the amount due at pickup.');
      await mutation.mutateAsync({ id: load.id, paymentMethod: method, collectionAmountCents: isDriverCollectionMethod(method) && amount.trim() ? toCents(amount) : null, collectionPayer: isDriverCollectionMethod(method) ? payer.trim() || null : null, collectionInstrument: isDriverCollectionMethod(method) ? instrument : null });
      setEditing(false);
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not save collection instructions.'); }
  };
  return <div className="col-span-2 space-y-2"><div className="text-xs font-medium">Payment and collection instructions</div>
    {editing ? <><Select aria-label="Payment method" className="w-full" value={method} onChange={setMethod} options={(['BILL', 'COP', 'COD'] as const).map((value) => ({ value, label: collectionLabel(value) }))} />
      {isDriverCollectionMethod(method) && <><Input aria-label="Collection amount in dollars" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="Amount to collect ($)" /><Input aria-label="Collection payer" value={payer} onChange={(event) => setPayer(event.target.value)} placeholder="Payer" /><Select aria-label="Accepted collection instrument" className="w-full" value={instrument} allowClear onChange={(value) => setInstrument(value ?? null)} options={COLLECTION_INSTRUMENTS.map((value) => ({ value, label: value.replaceAll('_', ' ') }))} /></>}
      <div className="flex gap-2"><KitButton size="sm" onClick={() => void save()} disabled={mutation.isPending}>Save instructions</KitButton><KitButton size="sm" variant="secondary" onClick={() => setEditing(false)} disabled={mutation.isPending}>Cancel</KitButton></div></> : <><p className="text-sm">{collectionLabel(load.paymentMethod)}{load.collectionAmountCents != null ? ` · ${formatUSD(load.collectionAmountCents)}` : ''}</p><KitButton size="sm" variant="secondary" disabled={disabled} onClick={open}>Edit instructions</KitButton></>}
  </div>;
}
