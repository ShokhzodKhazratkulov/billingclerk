"use client";

import { useState, useEffect, useCallback } from "react";
import { toast } from "@/components/kit/toast";
import { Check, Plugs, PlugsConnected, ArrowSquareOut } from "@/components/kit/icons";
import { Button } from "@/components/kit/button";
import { useConfirm } from "@/components/kit/confirm";

/** GET /api/qbo/status shape — non-secret facts only (never tokens). */
interface QboStatus {
  configured: boolean;
  connected: boolean;
  realmId: string | null;
  connectedAt: string | null;
  lastSyncAt: string | null;
}

/** Relative time, matching the ops-chip style ("3d ago"). Absolute on hover. */
function relativeTime(iso: string): string {
  const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

/**
 * QuickBooks Online connection card (Phase 7 #1). Lives inside the API &
 * Integrations tab (already owner/admin-gated). The OAuth connect + callback +
 * per-invoice sync all exist server-side; this is the UI that was missing —
 * status, connect, disconnect.
 *
 * Connect is a plain browser navigation (the /api/qbo/connect route 302s to
 * Intuit — a fetch can't follow that cross-origin consent redirect). Disconnect
 * is a POST to the owner/admin-gated route, behind a confirm.
 */
export const QboSection = () => {
  const [status, setStatus] = useState<QboStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [disconnecting, setDisconnecting] = useState(false);
  const confirm = useConfirm();

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/qbo/status");
      if (!res.ok) {
        toast.error("Failed to load QuickBooks status.");
        return;
      }
      setStatus((await res.json()) as QboStatus);
    } catch {
      toast.error("Network error loading QuickBooks status.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  const handleDisconnect = async () => {
    const ok = await confirm({
      title: "Disconnect QuickBooks?",
      body: "New invoices will stop syncing to QuickBooks until you reconnect. Invoices already pushed stay in QuickBooks — this only removes the connection.",
      confirmLabel: "Disconnect",
    });
    if (!ok) return;

    setDisconnecting(true);
    try {
      const res = await fetch("/api/qbo/disconnect", { method: "POST" });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        toast.error(body.error || "Failed to disconnect QuickBooks.");
        return;
      }
      toast.success("QuickBooks disconnected.");
      await fetchStatus();
    } catch {
      toast.error("Network error — QuickBooks was not disconnected.");
    } finally {
      setDisconnecting(false);
    }
  };

  return (
    <div className="space-y-3 p-6 bg-muted/50 rounded-xl border text-left">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h4 className="text-sm font-bold text-foreground">QuickBooks Online</h4>
          <p className="text-xs text-muted-foreground mt-1">
            Push invoices to QuickBooks and read payments back automatically.
          </p>
        </div>
        {status?.connected && (
          <div className="flex items-center gap-2 px-3 py-1 bg-success-bg text-success rounded-full border border-transparent text-3xs font-bold uppercase tracking-widest shrink-0">
            <Check weight="bold" className="w-2.5 h-2.5" /> Connected
          </div>
        )}
      </div>

      {loading ? (
        <div className="h-9 w-40 bg-muted rounded-md animate-pulse" />
      ) : !status?.configured ? (
        // App-level QBO creds absent → connect would 503. Say so, no dead button.
        <p className="text-xs text-muted-foreground">
          QuickBooks integration is not enabled for this deployment.
        </p>
      ) : status.connected ? (
        <div className="space-y-3">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
            <dt className="text-muted-foreground">Company (realm)</dt>
            <dd className="font-mono text-foreground truncate">{status.realmId}</dd>
            {status.connectedAt && (
              <>
                <dt className="text-muted-foreground">Connected</dt>
                <dd
                  className="text-foreground"
                  title={new Date(status.connectedAt).toLocaleString()}
                >
                  {relativeTime(status.connectedAt)}
                </dd>
              </>
            )}
            <dt className="text-muted-foreground">Last sync</dt>
            <dd
              className="text-foreground"
              title={status.lastSyncAt ? new Date(status.lastSyncAt).toLocaleString() : undefined}
            >
              {status.lastSyncAt ? relativeTime(status.lastSyncAt) : "No invoices synced yet"}
            </dd>
          </dl>
          <Button
            variant="destructive"
            size="sm"
            onClick={handleDisconnect}
            isLoading={disconnecting}
          >
            <Plugs weight="bold" />
            Disconnect
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">Not connected.</p>
          {/* Plain navigation, NOT fetch — /api/qbo/connect 302s to Intuit's
              consent screen, which fetch can't follow cross-origin. */}
          <Button href="/api/qbo/connect" size="sm">
            <PlugsConnected weight="bold" />
            Connect QuickBooks
            <ArrowSquareOut weight="bold" />
          </Button>
        </div>
      )}
    </div>
  );
};
