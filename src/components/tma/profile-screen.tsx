"use client";

/**
 * Profile — who the driver is signed in as, and the app's honest status.
 *
 * Deliberately thin: identity comes from initData, which the server validates
 * on every request, so there is nothing to edit here and no session to manage.
 * ZERO SERVER IMPORTS (C-8).
 */
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Buildings, DeviceMobile, User } from "@phosphor-icons/react";
import { tmaJson } from "@/lib/tma/request";
import { useTmaPlatform } from "@/lib/tma/platform/provider";
import { TmaSkeleton } from "./tma-shell";
import { TmaVisualKit } from "./visual-kits";
import { tmaVisualKitCatalog } from "./visual-kit-registry";

interface MeResponse {
  role: "owner" | "driver";
  driverName: string | null;
  orgName: string | null;
}

export function ProfileScreen() {
  const platform = useTmaPlatform();
  const { data, isPending, isError, error, refetch } = useQuery({
    queryKey: ["tma", "me"],
    queryFn: () => tmaJson<MeResponse>("/api/tma/me"),
  });

  if (isPending) return <TmaSkeleton rows={3} />;

  if (isError || !data) {
    return (
      <div className="p-4">
        <TmaVisualKit
          {...tmaVisualKitCatalog.queryError}
          title={error instanceof Error ? error.message : "Couldn't load your profile"}
          action={{ label: "Retry", onClick: () => void refetch() }}
          className="tma-animate-in"
        />
      </div>
    );
  }

  return (
    <div className="space-y-3 p-4 pb-8">
      <section className="tma-surface tma-panel tma-animate-in space-y-3">
        <Row
          icon={<User className="size-5" weight="fill" />}
          label="Driver"
          value={data.driverName ?? (data.role === "owner" ? "Owner (self-test)" : "—")}
        />
        <Row
          icon={<Buildings className="size-5" weight="fill" />}
          label="Carrier"
          value={data.orgName ?? "—"}
        />
      </section>

      <section className="tma-surface tma-panel tma-animate-in space-y-3">
        <Row
          icon={<DeviceMobile className="size-5" weight="fill" />}
          label="Telegram"
          value={
            platform.isHosted
              ? `${platform.hostPlatform} · v${platform.hostVersion}`
              : "Browser preview"
          }
        />
        {/* Stated plainly rather than hidden: if photo bytes are not durable on
            this device, a driver losing a session deserves to know why. */}
        <Row
          label="Offline photos"
          value={
            platform.photoBlobs.isSupported
              ? "Saved on device until uploaded"
              : "Not saved — stay on this screen while uploading"
          }
        />
      </section>

      <p className="px-1 text-xs text-[var(--tma-hint,#707579)]">
        You are signed in through Telegram. Dispatch manages your loads and pay —
        message them in this chat if something looks wrong.
      </p>
    </div>
  );
}

function Row({
  icon,
  label,
  value,
}: {
  icon?: React.ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="flex items-start gap-3">
      {icon && (
        <span className="mt-0.5 shrink-0 text-[var(--tma-hint,#707579)]">{icon}</span>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-xs text-[var(--tma-hint,#707579)]">{label}</p>
        <p className="truncate text-sm font-medium text-[var(--tma-text,#0a0a0a)]">{value}</p>
      </div>
    </div>
  );
}
