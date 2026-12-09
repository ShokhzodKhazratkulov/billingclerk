"use client";

/**
 * The signed-in user's identity + per-org role — the read-side companion to the
 * other TanStack Query hooks (use-loads, use-drivers). Wraps GET /api/me via
 * requestJson, which turns a 401 into a /login redirect (session expiry) so the
 * Settings screen never renders a stale identity.
 *
 * Role changes are rare (an admin has to edit a membership), so a generous
 * staleTime keeps this out of the refetch path on every tab switch.
 */
import { useQuery } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import type { Role } from "@/lib/require-role";

/** GET /api/me response shape (src/app/api/me/route.ts). */
export interface Me {
  email: string;
  name: string | null;
  role: string;
}

export const meKey = ["me"] as const;

export function useMe() {
  return useQuery<Me>({
    queryKey: meKey,
    queryFn: () => requestJson<Me>("/api/me"),
    // Role changes require an admin edit — far rarer than loads/drivers churn.
    staleTime: 5 * 60_000,
  });
}

/**
 * Client mirror of the COARSE, route-level grants require-role.ts enforces on
 * the server — the SINGLE display/gating truth for which Settings sections a
 * role may open. `owner` is omnipotent (bypasses every requireRole check), so it
 * is granted everything here too. Keep in lockstep with the server routes:
 *   - Team & Access  → /api/members + /api/invitations : requireRole(["admin"])
 *   - API Vault      → /api/settings                   : requireRole(["admin"])
 *   - Notifications  → /api/delivery-prefs             : requireRole(["owner","admin"])
 * The client gate must MIRROR the server, never exceed it.
 */
export type SettingsSection = "team" | "api" | "company" | "notifications";

const SECTION_GRANTS: Record<SettingsSection, Role[]> = {
  team: ["owner", "admin"],
  api: ["owner", "admin"],
  // Company profile / branding — PATCH /api/org is requireRole(["owner","admin"]).
  company: ["owner", "admin"],
  // Delivery prefs (Phase 1a-5) — same grant as Company, mirroring
  // /api/delivery-prefs's requireRole(["owner","admin"]).
  notifications: ["owner", "admin"],
};

/** True when `role` may open `section` — matches what the server would allow. */
export function canAccessSection(role: string | undefined, section: SettingsSection): boolean {
  if (!role) return false;
  return SECTION_GRANTS[section].includes(role as Role);
}

/** Display label per role (Profile identity + permission badges). */
export const ROLE_LABEL: Record<string, string> = {
  owner: "Owner",
  admin: "Administrator",
  dispatcher: "Dispatcher",
  accountant: "Accountant",
  driver: "Driver",
  readonly: "Read-Only",
};

/**
 * Per-role capability badges shown on the Profile screen. Mirrors the coarse,
 * route-level grants require-role.ts enforces — display copy, not the gate
 * itself (that is SECTION_GRANTS above). If RBAC tightens, update both.
 */
export const ROLE_PERMISSIONS: Record<string, string[]> = {
  owner: ["Full Access", "Team & Roles", "Billing & AR", "Dispatch", "AI Config"],
  admin: ["Team & Roles", "Billing & AR", "Dispatch", "AI Config"],
  dispatcher: ["Dispatch", "Loads Read/Write"],
  accountant: ["Billing & AR", "Settlements"],
  driver: ["Own Loads (read)"],
  readonly: ["Read-Only"],
};
