"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Input } from "antd";
import { useState } from "react";
import { requestJson } from "@/lib/hooks/request-json";

interface Review { id: string; driverName: string; equipmentLabel: string | null; completedAt: string; locationStatus: string | null }
interface OperationReview { id: string; driverId: string; driverName: string; truckId: string | null; trailerId: string | null; equipmentLabel: string; label: string; context: { purpose: "beforeLoading" | "afterUnloading"; operation: { kind: "load" | "tripStop"; id: string } } }
const reviewKey = ["pti-location-reviews"];
export function PtiLocationReviews() {
  const query = useQuery({ queryKey: reviewKey, queryFn: () => requestJson<{ reports: Review[]; operations: OperationReview[] }>("/api/settings/pti/exceptions") });
  return <section className="space-y-3">
    <h4 className="font-medium text-foreground">Location exceptions</h4>
    <p className="text-xs text-muted-foreground">These reports are saved with their actual GPS outcome. Authorizing an exception preserves that outcome and records your reason.</p>
    {query.error ? <p role="alert" className="text-sm text-danger">{query.error.message}</p> : null}
    {query.data?.reports.length === 0 ? <p className="text-sm text-muted-foreground">No location reviews pending.</p> : null}
    {query.data?.reports.map((report) => <ReviewRow report={report} key={report.id} />)}
    <h4 className="font-medium text-foreground">Operation inspection exceptions</h4>
    <p className="text-xs text-muted-foreground">These required inspections still belong to the original driver and rig. A reasoned exception resolves missing inspection evidence and preserves the real movement history. It cannot clear an unsafe vehicle.</p>
    {query.data?.operations.length === 0 ? <p className="text-sm text-muted-foreground">No operation exceptions pending.</p> : null}
    {query.data?.operations.map((operation) => <OperationReviewRow operation={operation} key={operation.id} />)}
  </section>;
}
function OperationReviewRow({ operation }: { operation: OperationReview }) {
  const [reason, setReason] = useState("");
  const client = useQueryClient();
  const mutation = useMutation({ mutationFn: () => requestJson("/api/settings/pti/exceptions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ driverId: operation.driverId, truckId: operation.truckId, trailerId: operation.trailerId, context: operation.context, reason }) }), onSuccess: () => client.invalidateQueries({ queryKey: reviewKey }) });
  return <div className="space-y-2 rounded-lg bg-muted/40 p-3">
    <p className="text-sm font-medium">{operation.driverName} · {operation.equipmentLabel}</p>
    <p className="text-xs text-muted-foreground">{operation.context.purpose === "beforeLoading" ? "Before loading" : "After unloading"} · {operation.label}</p>
    <Input.TextArea aria-label={`Operation exception reason for ${operation.driverName}`} placeholder="Record why this inspection exception is authorized" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} disabled={mutation.isPending} />
    <Button onClick={() => mutation.mutate()} disabled={reason.trim().length < 10} loading={mutation.isPending}>Authorize inspection exception</Button>
    {mutation.error ? <p role="alert" className="text-sm text-danger">{mutation.error.message}</p> : null}
  </div>;
}
function ReviewRow({ report }: { report: Review }) {
  const [reason, setReason] = useState("");
  const client = useQueryClient();
  const mutation = useMutation({ mutationFn: () => requestJson("/api/settings/pti/exceptions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ inspectionId: report.id, reason }) }), onSuccess: () => client.invalidateQueries({ queryKey: reviewKey }) });
  return <div className="space-y-2 rounded-lg bg-muted/40 p-3">
    <p className="text-sm font-medium">{report.driverName} · {report.equipmentLabel}</p>
    <p className="text-xs text-muted-foreground">{new Date(report.completedAt).toLocaleString()} · GPS {report.locationStatus ?? "unavailable"}</p>
    <Input.TextArea aria-label={`Exception reason for ${report.driverName}`} placeholder="Record why this location exception is authorized" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={1000} disabled={mutation.isPending} />
    <Button onClick={() => mutation.mutate()} disabled={reason.trim().length < 10} loading={mutation.isPending}>Authorize location exception</Button>
    {mutation.error ? <p role="alert" className="text-sm text-danger">{mutation.error.message}</p> : null}
  </div>;
}
