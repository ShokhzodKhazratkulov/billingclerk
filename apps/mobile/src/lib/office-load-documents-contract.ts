import { z } from 'zod';
import type { AppRole } from '@/domain/types';
import { ApiRequestError } from './api-error';

export const OFFICE_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
export const OFFICE_DOCUMENT_MIME_TYPES = [
  'application/pdf', 'image/jpeg', 'image/png', 'image/webp',
] as const;
export type OfficeDocumentKind = 'evidence' | 'ratecon';

export const officeLoadDocumentSchema = z.object({
  id: z.string().min(1),
  filename: z.string().nullable(),
  source: z.string(),
  kind: z.string(),
  mime: z.string().nullable(),
  sizeBytes: z.number().int().nonnegative().nullable(),
  createdAt: z.string().datetime(),
});
export type OfficeLoadDocument = z.infer<typeof officeLoadDocumentSchema>;
export const officeLoadDocumentsSchema = z.object({ documents: z.array(officeLoadDocumentSchema) });
export const officeDocumentUploadSchema = z.object({
  id: z.string().min(1), parsed: z.boolean(), needsReview: z.boolean(),
});
export const officeDocumentUrlSchema = z.object({
  url: z.string().url().refine((value) => {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  }),
});

export function officeDocumentAccess(role: AppRole) {
  return {
    view: role !== 'driver',
    attach: role === 'owner' || role === 'admin' || role === 'dispatcher',
  };
}

export type OfficeDocumentFailure =
  | 'unsupported_type' | 'too_large' | 'empty_file' | 'scope_changed'
  | 'unavailable' | 'cleanup_failed';
export class OfficeDocumentError extends Error {
  constructor(readonly code: OfficeDocumentFailure) {
    super(code);
    this.name = 'OfficeDocumentError';
  }
}

export function assertOfficeDocumentFile(mime: string | null | undefined, size: number) {
  if (!OFFICE_DOCUMENT_MIME_TYPES.some((allowed) => allowed === mime)) {
    throw new OfficeDocumentError('unsupported_type');
  }
  if (!Number.isSafeInteger(size) || size <= 0) throw new OfficeDocumentError('empty_file');
  if (size > OFFICE_DOCUMENT_MAX_BYTES) throw new OfficeDocumentError('too_large');
}

export function officeDocumentFailureMessage(error: unknown, action: 'list' | 'upload' | 'open') {
  if (error instanceof OfficeDocumentError) {
    const messages: Record<OfficeDocumentFailure, string> = {
      unsupported_type: 'Choose a PDF, JPEG, PNG, or WebP file.',
      too_large: 'This file is larger than 10 MB. Choose a smaller file.',
      empty_file: 'This file could not be read or is empty. Choose it again from Files.',
      scope_changed: 'Your workspace changed. Open this load again before continuing.',
      unavailable: 'This document could not be opened. Refresh the list and try again.',
      cleanup_failed: 'The temporary file could not be removed from this device. Refresh documents to check whether the attachment finished before attaching again.',
    };
    return messages[error.code];
  }
  if (error instanceof ApiRequestError) {
    if (error.status === 401 || error.status === 403) return 'Your account cannot perform this document action. Refresh your workspace.';
    if (error.status === 404) return 'This load or document is no longer available in your workspace.';
    if (error.status === 413) return 'This file is larger than 10 MB. Choose a smaller file.';
    if (error.status === 429) return 'Document uploads are busy. Wait a moment, then try again.';
    if (error.status === 503) return 'Document storage is unavailable. Try again later.';
  }
  if (action === 'upload') return 'The attachment was not confirmed. Refresh the document list before attaching again to avoid a duplicate.';
  return action === 'list'
    ? 'Documents could not be loaded. Check your connection and try again.'
    : 'The document could not be opened. Check your connection and try again.';
}

export function officeDocumentLabel(document: OfficeLoadDocument) {
  return document.filename?.trim() || 'Untitled document';
}

export function officeDocumentMeta(document: OfficeLoadDocument) {
  const kind = document.kind === 'ratecon' ? 'Rate confirmation' : 'Other evidence';
  const bytes = document.sizeBytes;
  const size = bytes === null ? null : bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
  return [kind, size].filter(Boolean).join(' · ');
}
