"use client";

/**
 * R12 — noise-sender management (/decisions/evidence). Lists the org's current
 * reconNoiseSenders (until now write-only — a sender added here was invisible to every
 * human surface, the R12 brief's "one-way suppression, permanent money hole") and lets an
 * owner/admin remove one. Adding a sender still happens from the Recon tab's "Mark sender
 * as noise" card action (use-recon-agent.ts's useMarkSenderNoise) — this panel is the
 * audit + undo half.
 *
 * Server-side role enforcement lives in the route (GET/DELETE /api/recon-agent/noise both
 * `requireRole(["owner","admin"])`) — this component's own role check only decides
 * whether to RENDER the remove button (C-2: the real enforcement is server-side either
 * way, so a lower-role user who somehow reached this button would still get a 403, never
 * a silent client-only bypass).
 */
import { Trash } from "@/components/kit/icons";
import { Card } from "@/components/kit/card";
import { Badge } from "@/components/kit/badge";
import { Button } from "@/components/kit/button";
import { TableSkeleton, QueryError } from "@/components/kit/query-state";
import { toast } from "@/components/kit/toast";
import { useMe } from "@/lib/hooks/use-me";
import { useNoiseSenders, useRemoveNoiseSender } from "@/lib/hooks/use-recon-evidence-queue";

export function NoiseSenderManager() {
  const { data: me } = useMe();
  const { data, isLoading, error, refetch } = useNoiseSenders();
  const remove = useRemoveNoiseSender();
  const canManage = me?.role === "owner" || me?.role === "admin";
  const senders = data?.senders ?? [];

  return (
    <Card className="p-4 space-y-3">
      <div>
        <h2 className="text-sm font-semibold text-foreground">Noise senders</h2>
        <p className="text-xs text-muted-foreground mt-0.5">
          Mail from these senders or domains stays in Emails but does not create payment-review
          cards. Add a sender from a payment-review card; remove one here to resume checking its mail.
        </p>
      </div>
      {isLoading ? (
        <TableSkeleton rows={3} cols={1} />
      ) : error ? (
        <QueryError message={error.message} onRetry={() => void refetch()} />
      ) : senders.length === 0 ? (
        <p className="text-sm text-muted-foreground py-4 text-center">
          No senders are suppressed.
        </p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {senders.map((sender) => (
            <li key={sender}>
              <Badge variant="neutral" className="gap-1.5 pr-1">
                {sender}
                {canManage && (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove ${sender} from the noise list`}
                    className="h-5 w-5 p-0"
                    isLoading={remove.isPending && remove.variables === sender}
                    onClick={() =>
                      remove.mutate(sender, {
                        onSuccess: () => toast.success(`${sender} removed from the noise list.`),
                        onError: (e) => toast.error(e.message),
                      })
                    }
                  >
                    <Trash weight="bold" className="w-3 h-3" />
                  </Button>
                )}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
