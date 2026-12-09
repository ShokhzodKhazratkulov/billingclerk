"use client";

import { toast } from "@/components/kit/toast";
import { Trash } from "@/components/kit/icons";
import { cn } from "@/lib/utils";
import { useDrivers } from "@/lib/hooks/use-loads";
import { useRemoveMember, useRevokeInvitation, useTeamAccess, useUpdateMember, type MemberPatch } from "@/lib/hooks/use-team-access";
import { TeamInvitationForm } from "./team-invitation-form";
import { useConfirm } from "@/components/kit/confirm";
import { Button } from "@/components/kit/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/kit/tooltip";

export const TeamSection = () => {
  const confirm = useConfirm();
  const team = useTeamAccess();
  const driverQuery = useDrivers();
  const revokeMutation = useRevokeInvitation();
  const updateMutation = useUpdateMember();
  const removeMutation = useRemoveMember();
  const invites = team.data?.invites ?? [];
  const members = team.data?.members ?? [];
  const drivers = (driverQuery.data ?? []).filter((driver) => driver.status === "Active");
  const memberRoles = ["owner", "admin", "dispatcher", "accountant", "readonly"];
  const mutating = revokeMutation.isPending || updateMutation.isPending || removeMutation.isPending;
  const loadError = team.error ?? driverQuery.error;

  const revoke = async (id: string) => {
    if (!(await confirm({
      title: "Revoke this invitation?",
      body: "The invite link stops working. You can re-invite the same email later.",
      confirmLabel: "Revoke invite",
    }))) return;
    try {
      await revokeMutation.mutateAsync(id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not revoke invitation.");
    }
  };

  const updateMember = async (id: string, patch: Omit<MemberPatch, "id">) => {
    try {
      await updateMutation.mutateAsync({ id, ...patch });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update member.");
    }
  };

  const removeMember = async (id: string, who: string) => {
    if (!(await confirm({
      title: "Remove member?",
      body: `Remove ${who} from this organization. They lose access immediately.`,
      confirmLabel: "Remove member",
    }))) return;
    try {
      await removeMutation.mutateAsync(id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not remove member.");
    }
  };

  if (loadError && (!team.data || !driverQuery.data)) return <div role="alert" className="space-y-3">
    <p className="text-sm text-destructive">Could not load team access. {loadError.message}</p>
    <Button variant="outline" onClick={() => { void team.refetch(); void driverQuery.refetch(); }}>Try again</Button>
  </div>;
  if (team.isPending || driverQuery.isPending) return <p role="status" className="text-sm text-muted-foreground">Loading team access…</p>;

  return (
    <TooltipProvider>
    <div>
      <div className="mb-6">
        <h2 className="text-lg font-bold text-foreground">Team & Access</h2>
        <p className="text-xs text-muted-foreground mt-1">Invite-only — only invited emails can sign in</p>
      </div>
      {loadError && <div role="alert" className="mb-4 space-y-2 rounded-xl bg-warning-bg p-3 text-sm text-warning">
        <p>Could not refresh team access. Showing the last loaded information.</p>
        <Button variant="outline" size="sm" onClick={() => { void team.refetch(); void driverQuery.refetch(); }}>Retry refresh</Button>
      </div>}
      <TeamInvitationForm invites={invites} members={members} drivers={drivers} refreshedAt={team.dataUpdatedAt} />

      {/* Active members — change role, suspend/reinstate, remove */}
      <h3 className="text-xs font-medium text-muted-foreground mb-2">Members</h3>
      <div className="divide-y border rounded-xl overflow-hidden mb-8">
        {members.length === 0 && <div className="px-4 py-6 text-sm text-muted-foreground text-center">No members yet.</div>}
        {members.map(m => (
          <div key={m.id} className="flex items-center justify-between px-4 py-3 hover:bg-muted/50">
            <div className="flex flex-col">
              <span className="text-sm font-bold text-foreground">{m.user?.email}{m.user?.name ? ` · ${m.user.name}` : ""}</span>
              <span className="text-3xs text-muted-foreground">{m.status}</span>
            </div>
            <div className="flex items-center gap-2">
              <Select
                disabled={mutating}
                value={m.role === "driver" ? `driver:${m.driverId ?? "unlinked"}` : m.role}
                onValueChange={(value) => {
                  if (value.startsWith("driver:")) {
                    const selectedDriverId = value.slice("driver:".length);
                    if (selectedDriverId !== "unlinked") {
                      void updateMember(m.id, { role: "driver", driverId: selectedDriverId });
                    }
                    return;
                  }
                  void updateMember(m.id, { role: value, driverId: null });
                }}
              >
                <SelectTrigger aria-label={`Role for ${m.user?.email || "this member"}`} size="sm" className="h-8 w-auto text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {memberRoles.map(r => <SelectItem key={r} value={r}>{r}</SelectItem>)}
                  {m.role === "driver" && !m.driverId ? (
                    <SelectItem value="driver:unlinked" disabled>driver · unlinked</SelectItem>
                  ) : null}
                  {drivers.map((driver) => (
                    <SelectItem
                      key={driver.id}
                      value={`driver:${driver.id}`}
                      disabled={members.some(
                        (other) => other.id !== m.id && other.driverId === driver.id
                      )}
                    >
                      driver · {driver.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {m.status === "active" ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={mutating}
                      onClick={() => updateMember(m.id, { status: "suspended" })}
                      className="text-3xs font-bold uppercase text-warning hover:bg-warning-bg"
                    >
                      Suspend
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Suspend</TooltipContent>
                </Tooltip>
              ) : (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={mutating}
                      onClick={() => updateMember(m.id, { status: "active" })}
                      className="text-3xs font-bold uppercase text-success hover:bg-success-bg"
                    >
                      Reinstate
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Reinstate</TooltipContent>
                </Tooltip>
              )}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    aria-label={`Remove ${m.user?.email || "member"}`}
                    disabled={mutating}
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => void removeMember(m.id, m.user?.email || "this member")}
                    className="text-destructive hover:bg-destructive/10"
                  >
                    <Trash weight="light" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Remove</TooltipContent>
              </Tooltip>
            </div>
          </div>
        ))}
      </div>

      <h3 className="text-xs font-medium text-muted-foreground mb-2">Invitations</h3>
      <div className="divide-y border rounded-xl overflow-hidden">
        {invites.length === 0 && <div className="px-4 py-6 text-sm text-muted-foreground text-center">No invitations yet.</div>}
        {invites.map(inv => (
          <div key={inv.id} className="flex items-center justify-between px-4 py-3 hover:bg-muted/50">
            <div className="flex flex-col">
              <span className="text-sm font-bold text-foreground">{inv.email}</span>
              <span className="text-3xs text-muted-foreground">{inv.role}{inv.invitedBy ? ` · by ${inv.invitedBy}` : ""}</span>
            </div>
            <div className="flex items-center gap-3">
              <span className={cn("px-2 py-0.5 rounded-md text-3xs font-bold uppercase tracking-tight", inv.status === "accepted" ? "bg-success-bg text-success" : inv.status === "expired" ? "bg-destructive/10 text-destructive" : "bg-warning-bg text-warning")}>
                {inv.status === "accepted" ? "Accepted" : inv.status === "expired" ? "Expired" : "Pending"}
              </span>
              {!inv.acceptedAt && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      aria-label={`Revoke invitation for ${inv.email}`}
                      disabled={mutating}
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => void revoke(inv.id)}
                      className="text-destructive hover:bg-destructive/10"
                    >
                      <Trash weight="light" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Revoke</TooltipContent>
                </Tooltip>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
    </TooltipProvider>
  );
};
