"use client";

/**
 * FND-2 rules grid: for each alert kind, which lead days fire in the app and
 * by email. Defaults are ON (the server's fold, rules.ts); every switch is a
 * stored override. The email column carries the DECIDING FACT from the
 * server (emailDeliveryReadiness): when delivery is not configured the
 * switches stay editable but the row says why nothing will be sent.
 */
import { useState } from "react";
import { Card } from "@/components/kit/card";
import { Badge } from "@/components/kit/badge";
import { Switch } from "@/components/kit/switch";
import { BlockSkeleton, QueryError } from "@/components/kit/query-state";
import { toast } from "@/components/kit/toast";
import { useNotificationRules, useUpdateNotificationRules } from "@/lib/hooks/use-notifications";
import { ruleKey, type RuleLike } from "@/lib/notifications/rules";
import { LEAD_DAY_OPTIONS, NOTIFICATION_CHANNELS, NOTIFICATION_CHANNEL_LABELS, NOTIFICATION_KINDS, NOTIFICATION_KIND_LABELS } from "@/lib/notifications/vocabulary";

const dayLabel = (d: number) => (d === 0 ? "Day of" : `${d}d`);

export function NotificationRulesSection() {
  const query = useNotificationRules();
  const update = useUpdateNotificationRules({ onSuccess: () => toast.success("Alert rules saved"), onError: (e) => toast.error(e.message) });
  const [pending, setPending] = useState<string | null>(null);
  if (query.isError) return <QueryError message={query.error.message} onRetry={() => void query.refetch()} />;
  if (query.isLoading || !query.data) return <BlockSkeleton className="h-48" />;
  const byKey = new Map(query.data.rules.map((r) => [ruleKey(r.kind, r.channel, r.leadDays), r]));
  const email = query.data.email;
  const toggle = (rule: RuleLike, enabled: boolean) => {
    const key = ruleKey(rule.kind, rule.channel, rule.leadDays);
    setPending(key);
    update.mutate({ rules: [{ kind: rule.kind, channel: rule.channel, leadDays: rule.leadDays, enabled }] }, { onSettled: () => setPending(null) });
  };
  return (
    <Card className="p-6 space-y-4">
      <div>
        <h3 className="text-base font-semibold">Alert rules</h3>
        <p className="text-sm text-muted-foreground">When each alert fires, per channel. In-app alerts land in the bell; emails go to every owner and admin as one daily digest. Defaults are on at 30 and 7 days.</p>
      </div>
      <div className="flex items-center gap-2 text-sm">
        <span className="text-muted-foreground">Email delivery:</span>
        {email.ready ? <Badge variant="success">Configured</Badge> : <><Badge variant="warning">{email.code === "EMAIL_DISABLED_FOR_ORG" ? "Off" : "Not configured"}</Badge><span className="text-xs text-muted-foreground">{email.message}</span></>}
      </div>
      <div className="overflow-x-auto">
        <div className="min-w-[640px] space-y-4">
          {NOTIFICATION_KINDS.map((kind) => (
            <div key={kind} className="rounded-md border border-border p-3">
              <p className="mb-2 text-sm font-medium">{NOTIFICATION_KIND_LABELS[kind]}</p>
              {NOTIFICATION_CHANNELS.map((channel) => (
                <div key={channel} className="grid grid-cols-[140px_repeat(5,minmax(0,1fr))] items-center gap-2 py-1">
                  <span className="text-xs uppercase tracking-wide text-muted-foreground">{NOTIFICATION_CHANNEL_LABELS[channel]}</span>
                  {LEAD_DAY_OPTIONS.map((d) => {
                    const rule = byKey.get(ruleKey(kind, channel, d));
                    if (!rule) return <span key={d} />;
                    const key = ruleKey(kind, channel, d);
                    return (
                      <label key={d} className="flex items-center gap-2 text-sm">
                        <Switch checked={rule.enabled} disabled={pending === key} onCheckedChange={(v) => toggle(rule, v === true)} aria-label={`${NOTIFICATION_KIND_LABELS[kind]} ${NOTIFICATION_CHANNEL_LABELS[channel]} ${dayLabel(d)}`} />
                        <span className="tabular-nums">{dayLabel(d)}</span>
                      </label>
                    );
                  })}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}
