"use client";

import { Lock } from "@/components/kit/icons";
import { ROLE_LABEL } from "@/lib/hooks/use-me";

/**
 * Shown when a viewer opens a Settings tab their role can't access. The tab
 * stays clickable (so the surface is discoverable) but reveals this locked
 * empty-state instead of the section — mirroring the server 403 the API would
 * return, without the dead-end fetch. `role` is the viewer's real role.
 */
export const LockedSection = ({ role }: { role: string }) => {
  const label = ROLE_LABEL[role] ?? role ?? "your role";
  return (
    <div className="flex flex-col items-center justify-center text-center py-20 px-8 border rounded-xl bg-card">
      <div className="w-14 h-14 rounded-xl bg-muted border flex items-center justify-center text-muted-foreground mb-4">
        <Lock weight="light" size={28} />
      </div>
      <h2 className="text-lg font-bold text-foreground">Restricted section</h2>
      <p className="text-sm text-muted-foreground mt-2 max-w-sm">
        Ask your admin — your role ({label}) doesn&apos;t have access to this section.
      </p>
    </div>
  );
};
