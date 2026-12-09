import { apiRequest } from './api';
import { currentActorScope, sameActor, type ActorScope } from './actor-scope';
import { multipartFile } from './multipart-file';
import { UPLOAD_DEADLINE_MS } from './request-deadline';
import {
  assertOfficeDocumentFile,
  OfficeDocumentError,
  officeDocumentUploadSchema,
  officeDocumentUrlSchema,
  officeLoadDocumentsSchema,
  type OfficeDocumentKind,
} from './office-load-documents-contract';

export function assertOfficeDocumentActor(scope: ActorScope) {
  if (!sameActor(currentActorScope(), scope)) throw new OfficeDocumentError('scope_changed');
}

export function officeLoadDocumentsKey(authenticationKey: string | null, loadId: string) {
  return ['office-load-documents', authenticationKey, loadId] as const;
}

export function officeLoadDocumentsPath(loadId: string) {
  if (!loadId.trim()) throw new OfficeDocumentError('unavailable');
  return `/api/loads/${encodeURIComponent(loadId)}/documents`;
}

export function readOfficeLoadDocuments(scope: ActorScope, loadId: string) {
  assertOfficeDocumentActor(scope);
  return apiRequest(officeLoadDocumentsPath(loadId), officeLoadDocumentsSchema);
}

/** URL is deliberately not a React Query value or a persisted snapshot. */
export async function readOfficeDocumentUrl(scope: ActorScope, loadId: string, documentId: string) {
  assertOfficeDocumentActor(scope);
  const result = await apiRequest(
    `${officeLoadDocumentsPath(loadId)}?download=${encodeURIComponent(documentId)}&format=json`,
    officeDocumentUrlSchema
  );
  assertOfficeDocumentActor(scope);
  return result.url;
}

export async function attachOfficeLoadDocument(scope: ActorScope, input: {
  loadId: string; uri: string; filename: string; mime: string; size: number; kind: OfficeDocumentKind;
}) {
  assertOfficeDocumentFile(input.mime, input.size);
  assertOfficeDocumentActor(scope);
  const body = new FormData();
  body.append('kind', input.kind);
  body.append('file', multipartFile(input.uri, input.filename, input.mime) as unknown as Blob);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPLOAD_DEADLINE_MS);
  try {
    // A 10 MB upload + server parsing needs the upload deadline, not the
    // default small-JSON deadline. The authenticated transport remains sole owner.
    return await apiRequest(officeLoadDocumentsPath(input.loadId), officeDocumentUploadSchema, {
      method: 'POST', body, signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}
