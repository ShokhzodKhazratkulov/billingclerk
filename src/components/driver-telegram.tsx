"use client";

/**
 * Drivers page (S5) — the compact "Telegram" block on a driver's profile.
 * Placed alongside ComplianceDocuments (same profile-surface precedent): its own
 * Card section, small by design (a status line + one action), reading
 * connection state from GET /api/drivers/invite?driverId= via
 * useDriverTelegramStatus.
 *
 * Three states:
 *  - connected: "Connected ✓ <label>" + [Disconnect] (with a confirm — this is
 *    destructive, ProfileDetails/driver-delete precedent for using useConfirm
 *    rather than a bare confirm()).
 *  - invited: "Invite sent" + [Copy invite link] — re-POSTs (rotates) and
 *    copies the fresh url; a readonly fallback input appears if the clipboard
 *    write is denied (accept-invite / inspection-link precedent).
 *  - none: [Invite to Telegram] — POSTs, copies the url + toasts, shows the
 *    same readonly fallback input.
 *
 * C-2: this block is display-only status; the actual connection gating lives
 * server-side (POST /api/loads/inspections/send 409s if unconnected).
 */
import * as React from "react";
import { PaperPlaneTilt, LinkSimple, CheckCircle } from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";
import { useConfirm } from "@/components/kit/confirm";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { Input } from "@/components/kit/input";
import { Skeleton } from "@/components/kit/skeleton";
import {
  useDriverTelegramStatus,
  useInviteDriver,
  useDisconnectDriver,
} from "@/lib/hooks/use-driver-telegram";
import { useMe } from "@/lib/hooks/use-me";
import { canManageDriverTelegram } from "@/lib/driver-permissions";

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function DriverTelegramSection({
  driverId,
  driverName,
}: {
  driverId: string;
  driverName: string;
}) {
  const confirm = useConfirm();
  const { data: me } = useMe();
  const canManage = canManageDriverTelegram(me?.role);
  // GET uses the same role gate as POST/DELETE. Do not issue a guaranteed-403
  // status request for a read-only viewer just to discover they cannot manage it.
  const { data, isLoading, error, refetch } = useDriverTelegramStatus(driverId, {
    enabled: canManage,
  });
  const invite = useInviteDriver(driverId);
  const disconnect = useDisconnectDriver(driverId);
  // The freshly-minted/rotated invite URL — shown as a readonly fallback when
  // the clipboard write is denied (headless/insecure-context precedent).
  const [inviteUrl, setInviteUrl] = React.useState<string | null>(null);

  const doInvite = () => {
    if (!canManage) return;
    invite.mutate(undefined, {
      onSuccess: async (res) => {
        setInviteUrl(res.url);
        const copied = await copyToClipboard(res.url);
        toast.success(copied ? "Invite link copied — text it to the driver" : "Invite link created — copy it below");
      },
    });
  };

  const doDisconnect = async () => {
    if (!canManage) return;
    if (
      !(await confirm({
        title: "Disconnect from Telegram?",
        body: `${driverName} will lose access to the Driver app until invited again.`,
        confirmLabel: "Disconnect",
      }))
    )
      return;
    disconnect.mutate(undefined, {
      onSuccess: () => setInviteUrl(null),
    });
  };

  if (isLoading) {
    return (
      <section aria-label="Telegram connection" className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">Telegram</h3>
        <Skeleton className="h-8 w-48" />
      </section>
    );
  }

  if (error) {
    return (
      <section aria-label="Telegram connection" className="space-y-2">
        <h3 className="text-sm font-semibold text-foreground">Telegram</h3>
        <div className="flex items-center gap-2">
          <span className="text-xs text-danger">Couldn&apos;t load status.</span>
          <Button
            variant="ghost"
            size="sm"
            className="h-auto px-0 text-xs hover:bg-transparent hover:underline"
            onClick={() => void refetch()}
          >
            Retry
          </Button>
        </div>
      </section>
    );
  }

  const status = data?.status ?? "none";

  return (
    <section aria-label="Telegram connection" className="space-y-2">
      <h3 className="text-sm font-semibold text-foreground">Telegram</h3>
      <div className="flex flex-wrap items-center gap-2">
        {status === "connected" && (
          <>
            <Badge variant="success">
              <CheckCircle weight="fill" /> Connected{data?.telegramLabel ? ` — ${data.telegramLabel}` : ""}
            </Badge>
            {canManage && (
              <Button
                variant="ghost"
                size="sm"
                className="text-danger hover:bg-danger-bg hover:text-danger"
                isLoading={disconnect.isPending}
                onClick={() => void doDisconnect()}
              >
                Disconnect
              </Button>
            )}
          </>
        )}
        {status === "invited" && (
          <>
            <Badge variant="info">Invite sent</Badge>
            {canManage && (
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                isLoading={invite.isPending}
                onClick={doInvite}
              >
                <LinkSimple className="size-3.5" weight="bold" />
                Copy invite link
              </Button>
            )}
          </>
        )}
        {status === "none" && canManage && (
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5"
            isLoading={invite.isPending}
            onClick={doInvite}
          >
            <PaperPlaneTilt className="size-3.5" weight="bold" />
            Invite to Telegram
          </Button>
        )}
        {!canManage && (
          <span className="text-xs font-medium text-muted-foreground">
            Read-only
          </span>
        )}
      </div>
      {canManage && inviteUrl && (
        <Input
          readOnly
          uiSize="sm"
          value={inviteUrl}
          onFocus={(e) => e.currentTarget.select()}
          aria-label="Driver Telegram invite link"
          className="font-mono text-xs"
        />
      )}
    </section>
  );
}
