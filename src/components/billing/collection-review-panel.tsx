'use client';
import { useState } from 'react';
import { Input } from 'antd';
import { formatUSD } from '@/lib/money';
import { canManagePaymentState } from '@/lib/payments/payment-permissions';
import { useMe } from '@/lib/hooks/use-me';
import { KitButton } from '@/components/kit/button';
import { toast } from '@/components/kit/toast';
import { useCollections, useReviewCollection, type CollectionReviewItem as Item } from '@/lib/hooks/use-collections';
function ReviewItem({ item, writable }: { item: Item; writable: boolean }) {
  const [note, setNote] = useState('');
  const mutation = useReviewCollection();
  const review = (action: 'reviewed' | 'follow_up') => {
    if (!item.report?.requestId) return;
    mutation.mutate({ loadId: item.loadId, requestId: item.report.requestId, action, note }, {
      onError: (error) => toast.error(error.message), onSuccess: () => toast.success('Collection review saved.'),
    });
  };
  const report = item.report;
  return <article className="rounded-md bg-muted/30 p-3 space-y-2">
    <div className="text-sm font-semibold">{item.loadNumber ?? item.loadId} · Collect {item.dueCents == null ? 'amount unconfirmed' : formatUSD(item.dueCents)} at {item.stage?.toLowerCase()}</div>
    <p className="text-xs text-muted-foreground">{item.payer ?? 'Payer unconfirmed'} · {item.instrument?.replaceAll('_', ' ') ?? 'Instrument unconfirmed'}</p>
    {report ? <>
      <p className="text-sm">Driver reported {formatUSD(report.amountCents)} · {report.outcome} · {report.collectedOn}</p>
      <p className="text-xs text-muted-foreground">Received {new Date(report.reportedAt).toLocaleString()} · {report.paymentInstrument?.replaceAll('_', ' ') ?? 'Instrument not supplied'}{report.paymentReference ? ` · ${report.paymentReference}` : ''}</p>
      {report.note && <p className="text-sm">{report.note}</p>}
      <p className="text-xs">{report.acknowledged ? 'Evidence reviewed by office' : 'Office review needed'}{report.reviewNote ? ` · ${report.reviewNote}` : ''}</p>
      {writable && report.requestId && <div className="space-y-2">
        <Input aria-label={`Office review note for ${item.loadNumber ?? item.loadId}`} value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} placeholder="Office review or follow-up note" />
        <div className="flex flex-wrap gap-2"><KitButton size="sm" disabled={mutation.isPending} onClick={() => review('reviewed')}>Mark evidence reviewed</KitButton><KitButton size="sm" variant="secondary" disabled={mutation.isPending || note.trim().length < 3} onClick={() => review('follow_up')}>Needs follow-up</KitButton></div>
      </div>}
    </> : <p className="text-sm">No driver outcome recorded yet.</p>}
  </article>;
}
export function CollectionReviewPanel({ loadId }: { loadId?: string }) {
  const { data: me } = useMe();
  const query = useCollections(loadId);
  if (query.isLoading) return <p className="text-xs">Loading collection reports…</p>;
  if (query.error) return <p role="alert" className="text-sm text-danger">{query.error.message}</p>;
  if (!query.data?.collections.length) return null;
  return <section className="col-span-2 space-y-3 p-3" aria-label="Driver collection review"><h2 className="text-base font-semibold">Driver collection review</h2>{!loadId && query.data.collections.length === 100 && <p className="text-xs">Showing the latest 100 reports. Review older reports from their load.</p>}<p className="text-xs text-muted-foreground">Review pickup and delivery evidence here. Payment receipts and driver recovery are recorded separately.</p>{query.data.collections.map((item) => <ReviewItem key={`${item.loadId}:${item.report?.requestId ?? "none"}`} item={item} writable={canManagePaymentState(me?.role)} />)}</section>;
}
