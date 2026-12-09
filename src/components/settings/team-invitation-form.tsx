"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/kit/button";
import { Input } from "@/components/kit/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/kit/select";
import { toast } from "@/components/kit/toast";
import { useConfirm } from "@/components/kit/confirm";
import { useCreateInvitation, type CreatedInvitation } from "@/lib/hooks/use-team-access";
import { useNotificationRules } from "@/lib/hooks/use-notifications";
import { driverAccountState, type DriverOption, type InviteRow, type MemberRow } from "@/lib/team-access";

export function TeamInvitationForm({ invites, members, drivers, refreshedAt }: {
  invites: InviteRow[];
  members: MemberRow[];
  drivers: DriverOption[];
  refreshedAt: number;
}) {
  const confirm = useConfirm();
  const create = useCreateInvitation();
  const emailReadiness = useNotificationRules();
  const emailInput = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("dispatcher");
  const [driverId, setDriverId] = useState<string | null>(null);
  const [delivery, setDelivery] = useState<"link" | "email">("link");
  // Keep the last successful link when a later creation or refresh fails.
  const [result, setResult] = useState<CreatedInvitation | null>(null);
  const canEmail = emailReadiness.data?.email.ready === true && !emailReadiness.isError;
  const effectiveDelivery = canEmail ? delivery : "link";
  const activeResult = result && (refreshedAt <= result.receivedAt || invites.some((invite) => invite.id === result.id && invite.status === "pending" && invite.expiresAt === result.expiresAt));

  function selectDriver(id: string, replaceEmail = false) {
    setDriverId(id);
    const driver = drivers.find((row) => row.id === id);
    if (driver) {
      const accountEmail = driverAccountState(driver, members, invites).email;
      if (accountEmail || replaceEmail || driverId !== null) setEmail(accountEmail);
    }
  }

  async function invite(event: React.FormEvent) {
    event.preventDefault();
    if (submitting.current) return;
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail || (role === "driver" && !driverId)) return;
    submitting.current = true;
    try {
      const previous = invites.find((row) => row.email.toLowerCase() === normalizedEmail && row.status === "pending");
      const retainedLink = activeResult && result.email === normalizedEmail;
      if ((previous || retainedLink) && !(await confirm({
        title: "Replace this invitation link?",
        body: "The previous link will stop working. Share the new link when you are ready.",
        confirmLabel: "Create new link",
      }))) return;
      setResult(await create.mutateAsync({ email: normalizedEmail, role, driverId: role === "driver" ? driverId : null, delivery: effectiveDelivery }));
      setEmail("");
      setDriverId(null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create invitation.");
    } finally {
      submitting.current = false;
    }
  }

  async function copyLink() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.link);
      toast.success("Invitation link copied.");
    } catch {
      toast.error("Could not copy automatically. Select and copy the link below.");
    }
  }

  return <div className="mb-8 space-y-5">
    <form onSubmit={invite} className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Input ref={emailInput} className="min-w-52 flex-1" placeholder="email@company.com" aria-label="Email address to invite" type="email" required maxLength={200} value={email} onChange={(event) => setEmail(event.target.value)} disabled={create.isPending} />
        <Select value={role} onValueChange={(value) => { if (role === "driver") setEmail(""); setRole(value); setDriverId(null); }} disabled={create.isPending}>
          <SelectTrigger aria-label="Role for invited member" className="h-9 w-auto text-sm"><SelectValue /></SelectTrigger>
          <SelectContent>{["admin", "dispatcher", "accountant", "driver", "readonly"].map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent>
        </Select>
        {role === "driver" && <Select value={driverId} onValueChange={selectDriver} disabled={create.isPending}>
          <SelectTrigger aria-label="Driver profile for invited member" className="h-9 min-w-44 text-sm"><SelectValue placeholder="Select driver" /></SelectTrigger>
          <SelectContent>{drivers.map((driver) => <SelectItem key={driver.id} value={driver.id} disabled={members.some((member) => member.driverId === driver.id)}>{driver.name}</SelectItem>)}</SelectContent>
        </Select>}
        <Select value={effectiveDelivery} onValueChange={(value) => setDelivery(value === "email" ? "email" : "link")} disabled={create.isPending}>
          <SelectTrigger aria-label="Invitation delivery" className="h-9 w-auto text-sm"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="link">Copy link · no email</SelectItem>
            <SelectItem value="email" disabled={!canEmail}>Send by email</SelectItem>
          </SelectContent>
        </Select>
        <Button type="submit" disabled={create.isPending || !email.trim() || (role === "driver" && !driverId)}>{create.isPending ? "Creating…" : effectiveDelivery === "link" ? "Create link" : "Send invitation"}</Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {effectiveDelivery === "link" ? "Creating a link does not send a message. Share it with the invited person when you are ready." : "An invitation will be emailed to this Google account."}
      </p>
      {emailReadiness.data?.email.ready === false && <p className="text-xs text-muted-foreground">{emailReadiness.data.email.message}</p>}
      {emailReadiness.isError && <p role="alert" className="text-xs text-warning">Email availability could not be checked. You can still create a link without email.</p>}
    </form>

    {activeResult && <section aria-label="Created invitation" aria-live="polite" className="rounded-xl bg-muted p-4 space-y-3">
      <div>
        <h3 className="font-semibold text-sm">Invitation link for {result.email}</h3>
        <p className="text-xs text-muted-foreground mt-1">{result.emailed ? "Email delivery was accepted. You can also copy the link." : result.delivery === "link" ? "Link created. No email was sent." : "Email delivery was not confirmed. Share this link directly."} Expires {new Date(result.expiresAt).toLocaleString()}.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Input aria-label="Created invitation link" className="min-w-52 flex-1" readOnly value={result.link} onFocus={(event) => event.target.select()} />
        <Button type="button" variant="outline" onClick={() => void copyLink()}>Copy invitation link</Button>
        <Button type="button" variant="ghost" onClick={() => setResult(null)}>Dismiss</Button>
      </div>
      {result.role === "driver" && <p className="text-xs text-muted-foreground">The driver first opens this invitation and continues with Google as {result.email}. After accepting, they install Haulspan from your TestFlight invitation and sign in with the same account. A TestFlight link alone does not grant company access.</p>}
    </section>}

    {drivers.length > 0 && <section aria-label="Driver account access" className="space-y-2">
      <h3 className="text-xs font-medium text-muted-foreground">Driver account access</h3>
      <div className="divide-y rounded-xl border overflow-hidden">
        {drivers.map((driver) => {
          const state = driverAccountState(driver, members, invites);
          return <div key={driver.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
            <div>
              <p className="text-sm font-semibold">{driver.name}</p>
              <p className="text-xs text-muted-foreground">{state.label}{state.email ? ` · ${state.email}` : " · enter the driver's Google account email"}</p>
            </div>
            {!state.member && <Button type="button" size="sm" variant="outline" disabled={create.isPending} onClick={() => {
              setRole("driver");
              setDelivery("link");
              selectDriver(driver.id, true);
              emailInput.current?.focus();
            }}>{state.invite ? "Prepare new link" : "Prepare invitation"}</Button>}
          </div>;
        })}
      </div>
    </section>}
  </div>;
}
