"use client";

/**
 * The in-app alert channel (FND-2): fired deliveries of the last 30 days,
 * newest first, in a popover off the topbar. "Unread" is a per-browser
 * convenience (the last-opened instant in localStorage), never a business
 * fact — the delivery row is the record. Office roles only; the recent
 * route re-checks (C-2).
 */
import Link from "next/link";
import { useId, useState, useSyncExternalStore } from "react";
import { KitButton } from "@/components/kit/button";
import { Bell } from "@/components/kit/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/kit/popover";
import { formatDateUTC } from "@/lib/date-utils";
import { useMe } from "@/lib/hooks/use-me";
import { useRecentNotifications, type DeliveryRow } from "@/lib/hooks/use-notifications";
import { EMAIL_STATUS_LABELS, isNotificationKind, NOTIFICATION_KIND_LABELS, type EmailStatus } from "@/lib/notifications/vocabulary";

const SEEN_KEY = "bc:alerts-seen-at";
/** localStorage as an external store (useSyncExternalStore): the server
 *  snapshot is 0 so SSR and the first client paint agree, then the browser's
 *  value takes over without a setState-in-effect. */
const listeners = new Set<() => void>();
function readSeen(): number { try { return Number(localStorage.getItem(SEEN_KEY) ?? 0) || 0; } catch { return 0; } }
function writeSeen(t: number): void { try { localStorage.setItem(SEEN_KEY, String(t)); } catch { /* private mode */ } for (const l of listeners) l(); }
function subscribeSeen(l: () => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; }
const emailLabel = (s: string) => (EMAIL_STATUS_LABELS as Record<string, string>)[s as EmailStatus] ?? s;

export function NotificationsBell() {
  const { data: me } = useMe();
  const allowed = me?.role !== undefined && me.role !== "driver";
  const query = useRecentNotifications(allowed);
  const [open, setOpen] = useState(false);
  const seenAt = useSyncExternalStore(subscribeSeen, readSeen, () => 0);
  const headingId = useId();
  if (!allowed) return null;
  const items: DeliveryRow[] = query.data?.items ?? [];
  const unread = items.filter((i) => new Date(i.sentAt).getTime() > seenAt).length;
  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) writeSeen(Date.now());
  };
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <KitButton variant="ghost" size="icon" aria-label={unread > 0 ? `Alerts, ${unread} new` : "Alerts"} className="relative text-muted-foreground hover:text-foreground">
          <Bell className="w-5 h-5" />
          {unread > 0 ? <span aria-hidden className="absolute -right-0.5 -top-0.5 min-w-4 rounded-full bg-destructive px-1 text-center text-2xs font-semibold leading-4 text-destructive-foreground">{unread > 99 ? "99+" : unread}</span> : null}
        </KitButton>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[380px] p-0" aria-labelledby={headingId}>
        <div className="flex items-center justify-between border-b border-border px-3 py-2">
          <span id={headingId} className="text-sm font-semibold">Alerts</span>
          <Link href="/settings?tab=notifications" className="text-xs text-muted-foreground hover:text-foreground">Rules</Link>
        </div>
        <ul className="max-h-[420px] overflow-y-auto">
          {items.length === 0 ? <li className="px-3 py-6 text-center text-sm text-muted-foreground">Nothing has crossed an alert threshold in the last 30 days.</li> : null}
          {items.map((i) => (
            <li key={i.id} className="border-b border-border last:border-0">
              <Link href={i.href} onClick={() => setOpen(false)} className="block px-3 py-2 hover:bg-muted/50">
                <span className="block text-sm font-medium">{i.title}</span>
                <span className="block text-xs text-muted-foreground">{i.body}</span>
                <span className="mt-0.5 block text-2xs uppercase tracking-wide text-muted-foreground">
                  {isNotificationKind(i.kind) ? NOTIFICATION_KIND_LABELS[i.kind] : i.kind} · {formatDateUTC(i.sentAt)}{i.emailStatus !== "off" ? ` · ${emailLabel(i.emailStatus)}` : ""}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
