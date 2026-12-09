"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import { driversKey } from "./load-keys";
import { organizationsKey } from "./use-organizations";
import type { InvitationInput, InvitationResult, InviteRow, MemberRow } from "@/lib/team-access";

export const teamAccessKey = ["team-access"] as const;
export type CreatedInvitation = InvitationResult & { receivedAt: number };

export function useTeamAccess() {
  return useQuery({
    queryKey: teamAccessKey,
    queryFn: async () => {
      const [invites, members] = await Promise.all([
        requestJson<InviteRow[]>("/api/invitations"),
        requestJson<MemberRow[]>("/api/members"),
      ]);
      return { invites, members };
    },
    // Refresh server-computed expiry while this settings screen stays open.
    refetchInterval: 60_000,
  });
}

function useInvalidateTeam() {
  const queryClient = useQueryClient();
  return () => Promise.all([
    queryClient.invalidateQueries({ queryKey: teamAccessKey }),
    queryClient.invalidateQueries({ queryKey: driversKey }),
    queryClient.invalidateQueries({ queryKey: organizationsKey }),
    queryClient.invalidateQueries({ queryKey: ["onboarding"] }),
  ]);
}

export function useCreateInvitation() {
  const invalidate = useInvalidateTeam();
  return useMutation({
    mutationFn: async (input: InvitationInput): Promise<CreatedInvitation> => {
      const result = await requestJson<InvitationResult>("/api/invitations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      return { ...result, receivedAt: Date.now() };
    },
    onSuccess: invalidate,
    // Bearer links stay only in the mounted form, never a persisted query cache.
    gcTime: 0,
  });
}

export function useRevokeInvitation() {
  const invalidate = useInvalidateTeam();
  return useMutation({
    mutationFn: (id: string) => requestJson<{ success: true }>(`/api/invitations?id=${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: invalidate,
  });
}

export interface MemberPatch { id: string; role?: string; status?: string; driverId?: string | null }

export function useUpdateMember() {
  const invalidate = useInvalidateTeam();
  return useMutation({
    mutationFn: (input: MemberPatch) => requestJson("/api/members", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    onSuccess: invalidate,
  });
}

export function useRemoveMember() {
  const invalidate = useInvalidateTeam();
  return useMutation({
    mutationFn: (id: string) => requestJson(`/api/members?id=${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: invalidate,
  });
}
