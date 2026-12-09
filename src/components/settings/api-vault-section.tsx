"use client";

import { useState, useEffect } from "react";
import {
  Check,
  WarningCircle as AlertCircle,
} from "@/components/kit/icons";
import { QboSection } from "./qbo-section";
import { QboSyncHealthSection } from "./qbo-sync-health";

const OPENROUTER_CONFIG_KEYS = ["OPENROUTER_API_KEY"] as const;

/**
 * Read-only status for an environment-managed credential set. The API returns
 * only {isSet}; raw values never enter the client.
 */
const EnvManagedCredentialRow = ({
  configKeys,
  label,
  description,
}: {
  configKeys: readonly string[];
  label: string;
  description: string;
}) => {
  const [status, setStatus] = useState<
    "loading" | "configured" | "not-configured" | "unavailable"
  >("loading");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const statuses = await Promise.all(
          configKeys.map(async (configKey) => {
            const res = await fetch(`/api/settings?key=${encodeURIComponent(configKey)}`);
            if (!res.ok) throw new Error("Failed to read environment status");
            const data = (await res.json()) as { isSet?: boolean };
            return Boolean(data.isSet);
          })
        );
        if (!cancelled) {
          setStatus(statuses.every(Boolean) ? "configured" : "not-configured");
        }
      } catch {
        if (!cancelled) setStatus("unavailable");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [configKeys]);

  return (
    <div className="space-y-2 p-6 bg-muted/50 rounded-xl border text-left">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h4 className="text-sm font-bold text-foreground">{label}</h4>
          <p className="text-xs text-muted-foreground mt-1">{description}</p>
        </div>
        {status === "configured" ? (
          <div className="flex items-center gap-2 px-3 py-1 bg-success-bg text-success rounded-full border border-transparent text-3xs font-bold uppercase tracking-widest whitespace-nowrap">
            <Check weight="bold" className="w-2.5 h-2.5" /> Managed via environment
          </div>
        ) : (
          <div className="px-3 py-1 bg-muted text-muted-foreground rounded-full border border-transparent text-3xs font-bold uppercase tracking-widest whitespace-nowrap">
            {status === "loading"
              ? "Checking"
              : status === "unavailable"
                ? "Status unavailable"
                : "Not configured"}
          </div>
        )}
      </div>
      {status === "not-configured" && (
        <p className="text-xs text-muted-foreground">
          Set <code className="font-mono">{configKeys.join(", ")}</code> in your
          environment to enable.
        </p>
      )}
    </div>
  );
};

export const APIVaultSection = () => {
  return (
    <div className="space-y-10">
      <div className="space-y-6">
        <div>
          <h2 className="text-xl font-bold text-foreground">API Vault</h2>
          <p className="text-xs text-muted-foreground mt-1">Encrypted key management</p>
        </div>

        <div className="bg-warning-bg border border-transparent p-4 rounded-xl flex gap-3">
          <AlertCircle className="w-5 h-5 text-warning flex-shrink-0" weight="fill" />
          <p className="text-xs font-semibold text-warning leading-relaxed">
            Platform AI credentials are managed via environment variables, not the database. Set them in your deployment environment; they can&apos;t be entered or read here.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4">
          <EnvManagedCredentialRow
            configKeys={OPENROUTER_CONFIG_KEYS}
            label="OpenRouter"
            description="Gemini 3 Flash for document reading, decision triage, collections drafts, and connected-message understanding"
          />
        </div>
      </div>

      {/* Integrations — QuickBooks connect/status/disconnect (Phase 7 #1).
          Lives on this tab so it inherits the owner/admin gate for free. */}
      <div className="space-y-6">
        <div>
          <h2 className="text-xl font-bold text-foreground">Integrations</h2>
          <p className="text-xs text-muted-foreground mt-1">Connected accounting systems</p>
        </div>
        <QboSection />
        {/* P2-4: renders nothing for a healthy/dormant org (zero-noise). */}
        <QboSyncHealthSection />
      </div>
    </div>
  );
};
