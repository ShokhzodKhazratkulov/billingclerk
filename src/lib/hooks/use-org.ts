"use client";

/**
 * Org profile / branding (Phase 7 #4) — GET the company record for the Company
 * settings form + PATCH to save. Logo upload is a separate multipart POST that
 * returns a fileKey the PATCH then persists as logoKey.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { requestJson } from "./request-json";

/** GET /api/org response (src/app/api/org/route.ts). */
export interface OrgProfile {
  id: string;
  name: string;
  logoKey: string | null;
  usDot: string | null;
  mcNumber: string | null;
  address: string | null;
  phone: string | null;
  remitTo: string | null;
}

/** Fields the PATCH accepts (all optional — partial update). logoKey is NOT
 *  client-writable (server-set by the upload route); clearing the logo is the
 *  removeLogo flag. */
export type OrgUpdate = Partial<Omit<OrgProfile, "id" | "logoKey">> & {
  removeLogo?: boolean;
};

export const orgKey = ["org"] as const;

export function useOrg() {
  return useQuery<OrgProfile>({
    queryKey: orgKey,
    queryFn: () => requestJson<OrgProfile>("/api/org"),
    staleTime: 5 * 60_000,
  });
}

export function useUpdateOrg() {
  const qc = useQueryClient();
  return useMutation<OrgProfile, Error, OrgUpdate>({
    mutationFn: (patch) =>
      requestJson<OrgProfile>("/api/org", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      }),
    onSuccess: (data) => {
      // Seed the cache with the saved row so the form + any header logo reflect
      // it immediately without a round-trip.
      qc.setQueryData(orgKey, data);
      qc.invalidateQueries({ queryKey: orgKey });
    },
  });
}

/** Upload a logo image (multipart). The route stores the file AND persists the
 *  key on the org server-side (the client never names a key — IDOR risk), so on
 *  success we just refresh the org cache to pick up the new logoKey. */
export function useUploadLogo() {
  const qc = useQueryClient();
  return useMutation<{ fileKey: string; filename: string }, Error, File>({
    mutationFn: async (file) => {
      const fd = new FormData();
      fd.append("file", file);
      // NOT requestJson — that sets no body/headers handling for FormData; a
      // bare fetch lets the browser set the multipart boundary. Still enforce
      // res.ok so a 4xx surfaces the server message.
      const res = await fetch("/api/org/logo", { method: "POST", body: fd });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || "Logo upload failed.");
      }
      return (await res.json()) as { fileKey: string; filename: string };
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: orgKey });
    },
  });
}
