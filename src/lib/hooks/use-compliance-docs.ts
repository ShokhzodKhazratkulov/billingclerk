"use client";

/**
 * TanStack layer for the compliance document spine (FND-1). Replaces the
 * document half of use-driver-profile.ts (retired, F-2): reads/writes
 * ComplianceDoc/ComplianceDocVersion through the /api/compliance/documents*
 * routes instead of the deleted /api/drivers/documents* ones.
 *
 * Every mutation invalidates, in this order: the slot list for the SUBJECT it
 * wrote, driversKey (the profile card reads its driver from the shared
 * ['drivers'] list — use-driver-profile.ts), complianceExpiringKeyRoot (the
 * nav badge), and complianceVersionsKeyRoot (D1/L3-F1/L4-F1 — the OPEN
 * drawer's version history; without this a renewal recorded while the drawer
 * is open leaves the old version badged "Current" until the 30s staleTime
 * clears) — asserted by compliance-invalidation.test.ts (C-4).
 */
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
} from "@tanstack/react-query";
import { toast } from "@/components/kit/toast";
import { requestJson } from "./request-json";
import { driversKey } from "./use-loads";
import { complianceExpiringKeyRoot } from "./use-compliance";
import type { ComplianceDocClass, ComplianceSubjectType } from "@/lib/compliance/catalog";

export type ComplianceSubject =
  | { type: "Driver"; id: string }
  | { type: "Truck"; id: string }
  | { type: "Trailer"; id: string }
  | { type: "Org" };

export interface ComplianceVersion {
  id: string;
  issuedOn: string | null;
  expiresOn: string | null;
  signedOn: string | null;
  fileKey: string | null;
  filename: string | null;
  documentNumber: string | null;
  issuingAuthority: string | null;
  cdlClass: string | null;
  cdlEndorsements: string[];
  notes: string | null;
  supersededAt: string | null;
  /** Snapshotted at write time from the session (org.email) — the
   *  AuditLog.userEmail convention (D-9). */
  recordedByEmail: string | null;
  createdAt: string;
}

/**
 * A1 (tree-1 follow-up X-1): the version-HISTORY row shape — ComplianceVersion
 * plus `supersededOn`, a DISPLAY-ONLY UTC day string the versions-HISTORY
 * endpoint (GET /api/compliance/documents/[id]/versions) alone emits, via
 * doc-current.ts's supersededOnFor. `ComplianceVersion` stays the WIRE type
 * shared with `ComplianceSlot.currentVersion` — the slot-list route never
 * sends this field, so it is deliberately NOT added there as a required (or
 * even optional) member.
 */
export type ComplianceVersionHistoryRow = ComplianceVersion & { supersededOn: string | null };

export interface ComplianceSlot {
  id: string;
  subjectType: ComplianceSubjectType;
  driverId: string | null;
  truckId: string | null;
  trailerId: string | null;
  docClass: ComplianceDocClass;
  category: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  currentVersion: ComplianceVersion | null;
}

export interface ComplianceWriteFields {
  issuedOn?: string | null;
  expiresOn?: string | null;
  signedOn?: string | null;
  documentNumber?: string | null;
  issuingAuthority?: string | null;
  cdlClass?: string | null;
  cdlEndorsements?: string[];
  notes?: string | null;
  filename?: string | null;
}

function subjectParams(subject: ComplianceSubject): Record<string, string> {
  if (subject.type === "Driver") return { subjectType: "Driver", driverId: subject.id };
  if (subject.type === "Truck") return { subjectType: "Truck", truckId: subject.id };
  if (subject.type === "Trailer") return { subjectType: "Trailer", trailerId: subject.id };
  return { subjectType: "Org" };
}

function subjectKeyPart(subject: ComplianceSubject): string {
  return subject.type === "Org" ? "Org" : `${subject.type}:${subject.id}`;
}

// --- query keys -------------------------------------------------------------
export const complianceDocsKey = (subject: ComplianceSubject) =>
  ["compliance-docs", subjectKeyPart(subject)] as const;
/** C2/L4-F1: the ROOT every complianceDocsKey(subject) is a child of. The
 *  settings-save mutation (use-compliance-settings.ts) invalidates THIS,
 *  never one subject's key, because a lead-days override can change the DQ
 *  pill on EVERY subject's slots table at once, not just the one open on
 *  screen. */
export const complianceDocsKeyRoot = ["compliance-docs"] as const;
/** D1/L3-F1/L4-F1: the ROOT every complianceVersionsKey(docId) is a child of —
 *  invalidating this root (rather than one docId) is what makes an open
 *  drawer's history refetch after ANY compliance write, not just a write on
 *  the exact slot the drawer happens to be showing. */
export const complianceVersionsKeyRoot = ["compliance-docs", "versions"] as const;
export const complianceVersionsKey = (docId: string) => [...complianceVersionsKeyRoot, docId] as const;

// --- reads ------------------------------------------------------------------

export function useComplianceDocs(
  subject: ComplianceSubject,
  options?: { includeArchived?: boolean }
) {
  const includeArchived = options?.includeArchived ?? false;
  return useQuery<ComplianceSlot[]>({
    queryKey: [...complianceDocsKey(subject), { includeArchived }] as const,
    queryFn: () =>
      requestJson<ComplianceSlot[]>(
        `/api/compliance/documents?${new URLSearchParams({
          ...subjectParams(subject),
          ...(includeArchived ? { includeArchived: "1" } : {}),
        })}`
      ),
  });
}

export function useComplianceVersions(docId: string | null) {
  return useQuery<{ doc: ComplianceSlot; versions: ComplianceVersionHistoryRow[] }>({
    queryKey: complianceVersionsKey(docId ?? ""),
    queryFn: () =>
      requestJson(`/api/compliance/documents/${encodeURIComponent(docId!)}/versions`),
    enabled: Boolean(docId),
  });
}

export function complianceVersionDownloadUrl(versionId: string): string {
  return `/api/compliance/documents/download?versionId=${encodeURIComponent(versionId)}`;
}

// --- mutations ---------------------------------------------------------------

type MutationExtras<TVars, TData> = Omit<UseMutationOptions<TData, Error, TVars>, "mutationFn">;

interface ComplianceWriteResponse {
  doc: ComplianceSlot;
  version: ComplianceVersion;
}

/** Shared wiring: invalidate the subject's slot list, the roster, and the
 *  compliance nav badge after every compliance mutation (C-4). */
function useComplianceMutation<TVars, TData>(
  subject: ComplianceSubject,
  mutationFn: (vars: TVars) => Promise<TData>,
  options?: MutationExtras<TVars, TData>
) {
  const qc = useQueryClient();
  const { onSuccess, onError, ...rest } = options ?? {};
  return useMutation<TData, Error, TVars>({
    mutationFn,
    onSuccess: (...args) => {
      qc.invalidateQueries({ queryKey: complianceDocsKey(subject) });
      qc.invalidateQueries({ queryKey: driversKey });
      qc.invalidateQueries({ queryKey: complianceExpiringKeyRoot });
      qc.invalidateQueries({ queryKey: complianceVersionsKeyRoot });
      onSuccess?.(...args);
    },
    onError: onError ?? ((e) => toast.error(e.message)),
    ...rest,
  });
}

export interface CreateComplianceVersionInput {
  category: string;
  fields: ComplianceWriteFields;
}

/** POST /api/compliance/documents — metadata-only version (fileKey: null). */
export function useCreateComplianceVersion(
  subject: ComplianceSubject,
  options?: MutationExtras<CreateComplianceVersionInput, ComplianceWriteResponse>
) {
  return useComplianceMutation<CreateComplianceVersionInput, ComplianceWriteResponse>(
    subject,
    ({ category, fields }) =>
      requestJson<ComplianceWriteResponse>("/api/compliance/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...subjectParams(subject), category, ...fields }),
      }),
    options
  );
}

export interface UploadComplianceVersionInput {
  file: File;
  category: string;
  fields: ComplianceWriteFields;
}

/** POST /api/compliance/documents/upload — file-bearing version. The route
 *  mints the storage key server-side (audit #1); the client never names one. */
export function useUploadComplianceVersion(
  subject: ComplianceSubject,
  options?: MutationExtras<UploadComplianceVersionInput, ComplianceWriteResponse>
) {
  return useComplianceMutation<UploadComplianceVersionInput, ComplianceWriteResponse>(
    subject,
    ({ file, category, fields }) => {
      const body = new FormData();
      body.append("file", file);
      for (const [key, value] of Object.entries(subjectParams(subject))) body.append(key, value);
      body.append("category", category);
      for (const [key, value] of Object.entries(fields)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
          for (const item of value) body.append(key, item);
        } else if (value !== null) {
          body.append(key, String(value));
        }
      }
      return requestJson<ComplianceWriteResponse>("/api/compliance/documents/upload", {
        method: "POST",
        body,
      });
    },
    options
  );
}

/** PATCH /api/compliance/documents/[id] {archived:true} — archive the slot.
 *  admin only (canArchiveComplianceSlot mirrors the route's server gate). */
export function useArchiveComplianceSlot(
  subject: ComplianceSubject,
  options?: MutationExtras<string, { success: boolean }>
) {
  return useComplianceMutation<string, { success: boolean }>(
    subject,
    (docId) =>
      requestJson<{ success: boolean }>(`/api/compliance/documents/${encodeURIComponent(docId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived: true }),
      }),
    options
  );
}

/** PATCH /api/compliance/documents/[id] {archived:false} — restore an
 *  archived slot (L5-F1/G1, the inverse of archiveSlot). admin only, same
 *  gate as archive. A 409 (the category was re-created while archived)
 *  surfaces through the mutation's onError like any other refusal. */
export function useRestoreComplianceSlot(
  subject: ComplianceSubject,
  options?: MutationExtras<string, { success: boolean }>
) {
  return useComplianceMutation<string, { success: boolean }>(
    subject,
    (docId) =>
      requestJson<{ success: boolean }>(`/api/compliance/documents/${encodeURIComponent(docId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived: false }),
      }),
    options
  );
}
