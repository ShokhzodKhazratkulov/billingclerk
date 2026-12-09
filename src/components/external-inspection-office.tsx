"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AppShell } from "@/components/kit/app-shell";
import { PageHeader } from "@/components/kit/page-header";
import { Card } from "@/components/kit/card";
import { Button } from "@/components/kit/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/kit/select";
import { useMe } from "@/lib/hooks/use-me";
import { useLoads } from "@/lib/hooks/use-loads";
import { useExternalInspectionTasks } from "@/lib/hooks/use-external-inspections";
import { inspectionProvider } from "@/lib/external-inspection/providers";
import { ExternalLoadPolicyEditor } from "@/components/external-inspection-settings";
import { ExternalInspectionDocumentReview } from "@/components/external-inspection-document-review";

export function ExternalInspectionOffice() {
  const { data: me } = useMe();
  const canReview = me?.role === "owner" || me?.role === "admin";
  const canRead = Boolean(me && me.role !== "driver");
  const query = useExternalInspectionTasks(canRead);
  const loadQuery = useLoads({ enabled: canReview });
  const [selectedTask, setSelectedTask] = useState<string | null>(null);
  const [selectedLoad, setSelectedLoad] = useState<string | null>(null);
  const tasks = query.data?.pages.flatMap((page) => page.tasks) ?? [];
  const selected = tasks.find((task) => task.loadId === selectedTask);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (selected?.loadId) reviewHeading.current?.focus(); }, [selected?.loadId]);
  return <AppShell><div className="haulspan-page-frame space-y-5">
    <PageHeader title="External inspections" description="Track driver confirmations and review the broker's actual documents." />
    <Link href="/customers" className="text-sm text-primary underline">Set broker inspection defaults in the Contact Book</Link>
    {!canRead && me ? <p role="alert">This view is for your carrier&apos;s office team.</p> : null}
    {canReview ? <Card className="gap-3 p-5">
      <h2 className="text-sm font-semibold">Choose inspection requirements before work starts</h2>
      <Select value={selectedLoad ?? undefined} onValueChange={setSelectedLoad}>
        <SelectTrigger aria-label="Choose a pending load"><SelectValue placeholder="Choose a pending load" /></SelectTrigger>
        <SelectContent>{(loadQuery.data ?? []).filter((load) => load.status === "Pending").map((load) => <SelectItem key={load.id} value={load.id}>{load.loadNumber ?? "Unnumbered load"} · {load.customerName} · {load.origin} → {load.destination}</SelectItem>)}</SelectContent>
      </Select>
      {loadQuery.isError ? <p role="alert" className="text-sm text-danger">Pending loads could not be loaded.</p> : null}
      {selectedLoad ? <ExternalLoadPolicyEditor key={selectedLoad} loadId={selectedLoad} /> : null}
    </Card> : null}
    {query.isError ? <p role="alert" className="text-sm text-danger">Inspection follow-up could not load. {query.error.message}</p> : null}
    {query.isLoading ? <p role="status">Loading inspection follow-up…</p> : null}
    {query.isSuccess && tasks.length === 0 ? <Card className="p-5 text-sm text-muted-foreground">No delivered loads with configured external inspections yet.</Card> : null}
    <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(16rem,1fr)_minmax(0,2fr)]">
      <ul className="space-y-3">{tasks.map((task) => <li key={task.loadId}>
        <Card className="gap-2 p-4">
          <p className="text-sm font-semibold">Load {task.loadNumber ?? "without a number"} · {task.customerName}</p>
          <p className="text-xs text-muted-foreground">{task.driverName ?? "Driver unassigned"} · {inspectionProvider(task.policy.providerId)?.name}</p>
          <p className="text-sm">{task.latest?.response === "submitted" ? "Driver confirmed submission" : task.latest?.response === "could_not" ? "Driver could not submit" : "Awaiting driver confirmation"}</p>
          {task.latest?.reason ? <p className="text-xs text-muted-foreground">{task.latest.reason}</p> : null}
          <p className="text-xs text-muted-foreground">{task.documentStatus === "received" ? "Document review recorded" : "Broker documents await review"}</p>
          <Button variant="outline" aria-label={`Review documents for load ${task.loadNumber ?? task.loadId} · ${task.customerName}`} onClick={() => {
            setSelectedTask(task.loadId);
            if (selectedTask === task.loadId) reviewHeading.current?.focus();
          }}>Review documents</Button>
        </Card>
      </li>)}</ul>
      {selected ? <section className="min-w-0 space-y-3">
        <h2 ref={reviewHeading} tabIndex={-1} className="text-sm font-semibold">Documents for load {selected.loadNumber ?? selected.loadId} · {selected.customerName}</h2>
        <ExternalInspectionDocumentReview key={selected.loadId} task={selected} canReview={canReview} />
      </section> : null}
    </div>
    {query.hasNextPage ? <Button variant="outline" disabled={query.isFetchingNextPage} onClick={() => { void query.fetchNextPage(); }}>Load more inspection follow-up</Button> : null}
  </div></AppShell>;
}
