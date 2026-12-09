"use client";

/**
 * Load documents (D2) — attach + list evidence on a load from the drawer.
 *
 * Split out of use-loads.ts (LOC ratchet, docs/ENGINEERING_STANDARDS.md
 * "Limits"). Re-exported in full from use-loads.ts so every existing
 * `import { X } from "@/lib/hooks/use-loads"` keeps working unchanged.
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
} from "@tanstack/react-query";
import { requestJson } from "./request-json";
import { loadsKey } from "./load-keys";

type MutationExtras<TVars, TData> = Omit<
  UseMutationOptions<TData, Error, TVars>,
  "mutationFn"
>;

/** One attached document as GET /api/loads/[id]/documents returns it (metadata
 *  only — no storage key; the download href is a query-string on the same route). */
export interface LoadDocument {
  id: string;
  filename: string | null;
  source: string;
  /** What the file IS ("ratecon" | "evidence"). Drives the "Ratecon" list badge and
   *  reflects the declared type. */
  kind: string;
  mime: string | null;
  sizeBytes: number | null;
  createdAt: string;
}

/** Per-load documents key so a single load's list invalidates without churning
 *  the whole ['loads'] query (C-4). */
export const loadDocumentsKey = (loadId: string) => ["load-documents", loadId] as const;

/** The download href for one attached doc (server 302s to a fresh presigned URL —
 *  the client never sees the storage key). */
export function loadDocumentDownloadHref(loadId: string, docId: string): string {
  return `/api/loads/${encodeURIComponent(loadId)}/documents?download=${encodeURIComponent(docId)}`;
}

/** useLoadDocuments(loadId) — the load's attached documents. Lazy via `enabled`
 *  (the drawer section fetches only once expanded, HistorySection precedent). */
export function useLoadDocuments(
  loadId: string | null | undefined,
  options?: { enabled?: boolean }
) {
  return useQuery<LoadDocument[]>({
    queryKey: loadDocumentsKey(loadId ?? ""),
    queryFn: async () => {
      const res = await requestJson<{ documents: LoadDocument[] }>(
        `/api/loads/${encodeURIComponent(loadId ?? "")}/documents`
      );
      return res.documents;
    },
    enabled: (options?.enabled ?? true) && !!loadId,
  });
}

export interface UploadLoadDocumentInput {
  loadId: string;
  file: File;
  /** The DECLARED document type — "ratecon" drives verification, "evidence" (default)
   *  never comparands. A TYPE, never a pointer. Absent → the server fail-safes to
   *  "evidence" (parseDocumentKind), so an unspecified attach is never a comparand. */
  kind?: "ratecon" | "evidence";
}

export interface UploadLoadDocumentResult {
  id: string;
  parsed: boolean;
  needsReview: boolean;
}

/** useUploadLoadDocument — POST multipart {file} to /api/loads/[id]/documents.
 *  The client sends ONLY the file (never a key/id pointer); the server derives
 *  the storage key + writes the row. On success invalidates THIS load's docs key
 *  (C-4) so the section refreshes. FormData sets its own multipart boundary — do
 *  NOT set Content-Type by hand (that would break the boundary). */
export function useUploadLoadDocument(
  options?: MutationExtras<UploadLoadDocumentInput, UploadLoadDocumentResult>
) {
  const qc = useQueryClient();
  const { onSuccess, ...rest } = options ?? {};
  return useMutation<UploadLoadDocumentResult, Error, UploadLoadDocumentInput>({
    mutationFn: ({ loadId, file, kind }) => {
      const form = new FormData();
      form.append("file", file);
      // Send the DECLARED type (a TYPE string, never a pointer). Omitted → the server
      // fail-safes to "evidence". FormData sets its own multipart boundary — no manual
      // Content-Type.
      if (kind) form.append("kind", kind);
      return requestJson<UploadLoadDocumentResult>(
        `/api/loads/${encodeURIComponent(loadId)}/documents`,
        { method: "POST", body: form }
      );
    },
    onSuccess: (data, vars, ...rest2) => {
      qc.invalidateQueries({ queryKey: loadDocumentsKey(vars.loadId) });
      // A failed/uncertain ratecon parse can set Load/Order.needsReview in this
      // same mutation. ACC-2 also carries invoiceDocs eligibility on loadsKey,
      // so every rate-con/evidence attach refreshes the Generate gate (C-4).
      qc.invalidateQueries({ queryKey: loadsKey });
      onSuccess?.(data, vars, ...rest2);
    },
    ...rest,
  });
}
