"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { CaretDown, MapPin, Phone } from "@/components/kit/icons";
import { toast } from "@/components/kit/toast";
import { KitButton } from "@/components/kit/button";
import { Input } from "@/components/kit/input";
import { relativeTime } from "@/components/load-history-section";
import { checkinDisplay, type LoadCheckinView as CheckinRow } from "@/lib/checkin-shared";
import { usePhoneCheckin } from "@/lib/hooks/use-phone-checkin";
import { useMe } from "@/lib/hooks/use-me";
import { cn } from "@/lib/utils";

/** Driver GPS check-ins for this load (written by the TMA's Check in button).
 *  Same lazy-collapsed shape as HistorySection: the fetch fires on expand. */
export function LoadDrawerCheckins({ loadId }: { loadId: string }) {
  const [open, setOpen] = React.useState(false);
  const [note, setNote] = React.useState("");
  const phoneCheckin = usePhoneCheckin();
  const { data: me } = useMe();
  const canRecordPhone = me ? ["owner", "admin", "dispatcher"].includes(me.role) : false;
  const { data, isLoading, isError, refetch } = useQuery<{ checkins: CheckinRow[] }>({
    queryKey: ["load-checkins", loadId],
    queryFn: async () => {
      const res = await fetch(`/api/loads/checkins?loadId=${encodeURIComponent(loadId)}`);
      if (!res.ok) throw new Error("Failed to load check-ins");
      return res.json();
    },
    enabled: open,
  });
  const rows = data?.checkins ?? [];

  return (
    <div className="space-y-3">
      <KitButton
        onClick={() => setOpen((o) => !o)}
        variant="ghost"
        className="w-full h-auto justify-between px-0 text-xs font-semibold text-foreground uppercase tracking-wide hover:bg-transparent"
      >
        Driver check-ins
        <CaretDown className={cn("w-3.5 h-3.5 text-muted-foreground transition-transform", open && "rotate-180")} weight="bold" />
      </KitButton>
      {open && (
        <div className="space-y-3">
          {canRecordPhone && <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              phoneCheckin.mutate({ loadId, note: note.trim() || null }, {
                onSuccess: () => { setNote(""); toast.success("Phone check-in recorded."); },
                onError: (error) => toast.error(error.message),
              });
            }}
          >
            <Input
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={500}
              placeholder="Optional call note"
              aria-label="Phone check-in note"
              className="min-w-0 flex-1"
            />
            <KitButton type="submit" variant="outline" className="h-9 shrink-0" disabled={phoneCheckin.isPending}>
              <Phone className="size-4" /> {phoneCheckin.isPending ? "Recording…" : "Driver called"}
            </KitButton>
          </form>}
          {isLoading ? (
            <div className="space-y-2">
              {[0, 1].map((i) => <div key={i} className="h-9 rounded-md bg-muted/60 animate-pulse" />)}
            </div>
          ) : isError ? (
            <div className="flex items-center justify-between gap-3 rounded-md border border-danger/30 bg-danger-bg px-3 py-2.5">
              <span className="text-sm text-danger">Couldn&apos;t load check-ins.</span>
              <KitButton
                onClick={() => void refetch()}
                variant="ghost"
                className="h-auto shrink-0 px-0 text-xs font-medium text-danger hover:bg-transparent hover:underline"
              >
                Retry
              </KitButton>
            </div>
          ) : rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No GPS or phone check-ins yet.</p>
          ) : (
            <div className="divide-y border rounded-md">
              {rows.map((checkin) => {
                const display = checkinDisplay(checkin);
                return <div key={checkin.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-medium text-foreground truncate">{checkin.driverName}</div>
                    <div className="text-xs text-muted-foreground">
                      {relativeTime(checkin.createdAt)}
                      {checkin.accuracy != null ? ` · ±${Math.round(checkin.accuracy)}m` : ""}
                    </div>
                    {display.note && <div className="text-xs text-foreground break-words">{display.note}</div>}
                  </div>
                  {display.isPhone ? <Phone className="size-4 shrink-0 text-muted-foreground" aria-label="Phone check-in" /> : display.mapsUrl && <a
                    href={display.mapsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Open ${checkin.driverName}'s check-in location in maps`}
                    className="flex size-9 shrink-0 items-center justify-center rounded-md text-primary hover:bg-muted"
                  >
                    <MapPin className="w-4 h-4" weight="bold" />
                  </a>}
                </div>;
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
