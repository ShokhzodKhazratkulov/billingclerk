"use client";

import * as React from "react";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Checkbox } from "@/components/kit/checkbox";
import { Input } from "@/components/kit/input";
import { Label } from "@/components/kit/label";
import { QueryError } from "@/components/kit/query-state";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import { toast } from "@/components/kit/toast";
import {
  useLoadAccessorials,
  useMutateAccessorial,
} from "@/lib/hooks/use-accessorials";
import { formatUSD, invoiceFaceValueCents } from "@/lib/money";
import {
  ACCESSORIAL_KINDS,
  ACCESSORIAL_KIND_LABELS,
  type AccessorialKind,
} from "@/lib/revenue/accessorial-vocabulary";
import { approvedBillableAccessorialCents } from "@/lib/revenue/accessorial-view";

interface AccessorialPanelProps {
  loadId: string;
  financialsId?: string | null;
  grossRateCents: number;
  invoiceStatus: string;
  invoiceNumber?: string | null;
  role?: string;
}

const WRITE_ROLES = new Set(["owner", "admin", "dispatcher", "accountant"]);
const APPROVE_ROLES = new Set(["owner", "admin", "accountant"]);
const BILLED_STATUSES = new Set(["Invoiced", "Sent", "Overdue", "Paid"]);

export function AccessorialPanel({
  loadId,
  financialsId,
  grossRateCents,
  invoiceStatus,
  invoiceNumber,
  role,
}: AccessorialPanelProps) {
  const query = useLoadAccessorials(loadId);
  const mutation = useMutateAccessorial(loadId, financialsId);
  const [kind, setKind] = React.useState<AccessorialKind>("detention");
  const [amount, setAmount] = React.useState("");
  const [billable, setBillable] = React.useState(true);
  const [notes, setNotes] = React.useState("");
  const [approvalRefs, setApprovalRefs] = React.useState<Record<string, string>>({});
  const canWrite = role ? WRITE_ROLES.has(role) : false;
  const canApprove = role ? APPROVE_ROLES.has(role) : false;
  const frozen = Boolean(invoiceNumber) || BILLED_STATUSES.has(invoiceStatus);
  const rows = query.data ?? [];
  const activeRows = rows.filter((row) => row.voidedAt === null);
  const accessorialCents = approvedBillableAccessorialCents(rows);
  const faceValueCents = invoiceFaceValueCents(grossRateCents, accessorialCents);

  async function run(input: Parameters<typeof mutation.mutateAsync>[0], success: string) {
    try {
      await mutation.mutateAsync(input);
      toast.success(success);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Accessorial request failed");
    }
  }

  async function create() {
    if (!amount.trim() || mutation.isPending) return;
    await run(
      { action: "create", kind, amount: amount.trim(), billable, notes: notes.trim() || null },
      "Accessorial added.",
    );
    setAmount("");
    setNotes("");
  }

  return (
    <div id="load-drawer-accessorials" className="col-span-2 scroll-mt-14 rounded-md border bg-muted/20 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-xs font-semibold text-foreground">Accessorials</p>
          <p className="text-2xs text-muted-foreground">
            Approved + billable {formatUSD(accessorialCents)} · invoice total {formatUSD(faceValueCents)}
          </p>
        </div>
        {frozen ? <Badge variant="neutral">Frozen on invoice</Badge> : null}
      </div>

      {query.isLoading ? <p className="mt-3 text-xs text-muted-foreground">Loading accessorials…</p> : null}
      {query.error ? (
        <div className="mt-3">
          <QueryError message={query.error.message} onRetry={() => void query.refetch()} />
        </div>
      ) : null}

      {activeRows.length > 0 ? (
        <ul className="mt-3 space-y-2">
          {activeRows.map((row) => (
            <li key={row.id} className="rounded-md border bg-card p-2.5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="text-xs font-medium">
                    {ACCESSORIAL_KIND_LABELS[row.kind]} · {formatUSD(row.amountCents)}
                  </p>
                  <div className="mt-1 flex flex-wrap gap-1">
                    <Badge variant={row.billable ? "info" : "neutral"}>{row.billable ? "Billable" : "Non-billable"}</Badge>
                    <Badge variant={row.brokerApproved ? "success" : "warning"}>
                      {row.brokerApproved ? "Broker approved" : "Approval required"}
                    </Badge>
                  </div>
                  {row.approvalReference ? (
                    <p className="mt-1 text-2xs text-muted-foreground">Approval: {row.approvalReference}</p>
                  ) : null}
                  {row.notes ? <p className="mt-1 text-2xs text-muted-foreground">{row.notes}</p> : null}
                </div>
                {canWrite && !frozen ? (
                  <div className="flex flex-wrap justify-end gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={mutation.isPending}
                      onClick={() => void run(
                        { action: "update", accessorialId: row.id, billable: !row.billable },
                        row.billable ? "Accessorial removed from billing." : "Accessorial marked billable.",
                      )}
                    >
                      {row.billable ? "Make non-billable" : "Make billable"}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={mutation.isPending}
                      onClick={() => void run({ action: "void", accessorialId: row.id }, "Accessorial voided.")}
                    >
                      Void
                    </Button>
                  </div>
                ) : null}
              </div>

              {canApprove && !frozen ? (
                row.brokerApproved ? (
                  <Button
                    className="mt-2"
                    size="sm"
                    variant="outline"
                    disabled={mutation.isPending}
                    onClick={() => void run(
                      { action: "revoke-approval", accessorialId: row.id },
                      "Broker approval revoked.",
                    )}
                  >
                    Revoke approval
                  </Button>
                ) : (
                  <div className="mt-2 flex flex-col gap-1.5 sm:flex-row">
                    <Input
                      aria-label={`Written approval reference for ${ACCESSORIAL_KIND_LABELS[row.kind]}`}
                      placeholder="Email/thread/reference"
                      value={approvalRefs[row.id] ?? ""}
                      onChange={(event) => setApprovalRefs((current) => ({
                        ...current,
                        [row.id]: event.target.value,
                      }))}
                    />
                    <Button
                      size="sm"
                      disabled={mutation.isPending || !(approvalRefs[row.id] ?? "").trim()}
                      onClick={() => void run(
                        {
                          action: "approve",
                          accessorialId: row.id,
                          approvalReference: (approvalRefs[row.id] ?? "").trim(),
                        },
                        "Broker approval recorded.",
                      )}
                    >
                      Approve
                    </Button>
                  </div>
                )
              ) : null}
            </li>
          ))}
        </ul>
      ) : !query.isLoading && !query.error ? (
        <p className="mt-3 text-xs text-muted-foreground">No active accessorials.</p>
      ) : null}

      {canWrite && !frozen ? (
        <div className="mt-3 grid gap-2 border-t pt-3 sm:grid-cols-2">
          <div className="grid gap-1">
            <Label htmlFor={`accessorial-kind-${loadId}`}>Type</Label>
            <Select
              value={kind}
              onValueChange={(value) => setKind(value as AccessorialKind)}
            >
              <SelectTrigger id={`accessorial-kind-${loadId}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ACCESSORIAL_KINDS.map((value) => (
                  <SelectItem key={value} value={value}>{ACCESSORIAL_KIND_LABELS[value]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1">
            <Label htmlFor={`accessorial-amount-${loadId}`}>Amount ($)</Label>
            <Input
              id={`accessorial-amount-${loadId}`}
              inputMode="decimal"
              placeholder="150.00"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </div>
          <div className="grid gap-1 sm:col-span-2">
            <Label htmlFor={`accessorial-notes-${loadId}`}>Notes</Label>
            <Input
              id={`accessorial-notes-${loadId}`}
              placeholder="Reason or supporting detail"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
          </div>
          <Checkbox
            checked={billable}
            onCheckedChange={(checked) => setBillable(checked === true)}
            className="text-xs text-foreground"
          >
            Billable to broker
          </Checkbox>
          <Button disabled={mutation.isPending || !amount.trim()} onClick={() => void create()}>
            Add accessorial
          </Button>
        </div>
      ) : null}
    </div>
  );
}
