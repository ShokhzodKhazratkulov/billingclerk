"use client";

import { useTheme } from "next-themes";
import { useQueryClient } from "@tanstack/react-query";
import { User, Check } from "@/components/kit/icons";
import { Card } from "@/components/kit/card";
import { Button } from "@/components/kit/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/kit/select";
import { useMe, ROLE_LABEL, ROLE_PERMISSIONS } from "@/lib/hooks/use-me";
import { McpConnectionsSection } from "./mcp-connections-section";

const THEME_OPTIONS = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];

export const ProfileSection = () => {
  const queryClient = useQueryClient();
  const { data: me, isLoading } = useMe();
  // next-themes: `theme` is undefined until the provider mounts + hydrates, so
  // fall back to "system" for the select rather than rendering an empty value.
  const { theme, setTheme } = useTheme();

  const role = me?.role ?? "";
  const displayName = me?.name?.trim() || me?.email || (isLoading ? "…" : "Account");
  const roleLabel = ROLE_LABEL[role] ?? (role ? role : "");
  const permissions = ROLE_PERMISSIONS[role] ?? [];

  return (
    <div className="space-y-6">
      <h2 className="text-xl font-bold text-foreground">User Profile</h2>
      <Card className="gap-6 p-6 sm:p-8">
        <div className="flex items-center gap-6">
          <div className="w-20 h-20 rounded-xl bg-muted border flex items-center justify-center text-3xl text-muted-foreground">
            <User weight="light" size={40} />
          </div>
          <div>
            <p className="text-lg font-bold text-foreground">{displayName}</p>
            <p className="text-xs text-muted-foreground mt-1">
              {roleLabel ? `${roleLabel}${me?.email ? ` • ${me.email}` : ""}` : (isLoading ? "Loading…" : (me?.email ?? "Not signed in"))}
            </p>
          </div>
        </div>
        <div className="pt-6 border-t flex justify-end items-center">
          <Button
            variant="destructive"
            size="lg"
            onClick={async () => {
              const { authClient } = await import("@/lib/auth-client");
              // Drop every cached query BEFORE the redirect: a stale tenant's
              // loads/drivers must never flash if another account signs in
              // on this browser (cross-tenant flash).
              queryClient.clear();
              await authClient.signOut({
                fetchOptions: {
                  onSuccess: () => {
                    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- End the authenticated document and its cached client state on logout.
                    window.location.href = "/login";
                  },
                },
              });
            }}
          >
            Logout Session
          </Button>
        </div>
      </Card>

      <div className="bg-card border p-6 rounded-xl space-y-3">
        <div>
          <h4 className="text-sm font-bold text-foreground">Appearance</h4>
          <p className="text-xs text-muted-foreground mt-1">Theme applies to this browser only.</p>
        </div>
        <Select value={theme ?? "system"} onValueChange={setTheme}>
          <SelectTrigger aria-label="Theme" className="h-9 w-auto text-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {THEME_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {permissions.length > 0 && (
        <div className="bg-primary/5 border border-primary/20 p-6 rounded-xl">
          <h4 className="text-sm font-bold text-foreground">
            Active Permissions <span className="font-normal text-muted-foreground">· {roleLabel}</span>
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
            {permissions.map((p) => (
              <div key={p} className="flex items-center gap-2 text-sm font-medium text-primary">
                <Check weight="bold" className="w-3 h-3" /> {p}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Self-scoped: accountants can hold MCP grants even though the API &
          Integrations settings tab is owner/admin-only. */}
      <div className="bg-card border p-6 rounded-xl">
        <McpConnectionsSection />
      </div>
    </div>
  );
};
