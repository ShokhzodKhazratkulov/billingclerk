import { preparePtiPhotoParts } from './pti-photo-parts';
import { commandRequestId } from './pti-command-request-id';
import { apiRequest } from '@/lib/api';
import { multipartFile } from '@/lib/multipart-file';
import type { PtiSubmissionItem, PtiType } from './pti-domain';
import {
  resolvePriorReviewForSubmission,
  submittableZoneTimings,
} from './pti-zone-contract';
import {
  ptiHistoryResponseSchema,
  ptiPhotoResponseSchema,
  ptiSubmitResponseSchema,
  ptiTodayResponseSchema,
  type PtiHistoryResponse,
  type PtiPhotoResponse,
  type PtiSubmitResponse,
  type PtiTodayResponse,
} from './pti-schemas';
import type { PtiDraft, PtiQueuedPhoto } from './pti-store';

/**
 * Every request here goes through `apiRequest` (`@/lib/api`) — the app's
 * single reviewed network boundary. `verify-ios-network-source-contract.mjs`
 * rejects any OTHER `fetch` call site in the app, including multipart ones:
 * `apiRequest` never forces a `Content-Type`, so handing it a `FormData` body
 * still lets the runtime set the multipart boundary itself. Do not add a raw
 * `fetch` here even for the file-upload endpoints — route them through
 * `apiRequest` like everything else in this file.
 */

export async function fetchPtiToday(): Promise<PtiTodayResponse> {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  return apiRequest(
    `/api/mobile/v1/pti/today?timeZone=${encodeURIComponent(timeZone)}`,
    ptiTodayResponseSchema
  );
}

export async function fetchPtiHistory(days = 30): Promise<PtiHistoryResponse> {
  return apiRequest(
    `/api/mobile/v1/pti?days=${encodeURIComponent(String(days))}`,
    ptiHistoryResponseSchema
  );
}

export async function submitPti(
  draft: PtiDraft,
  items: PtiSubmissionItem[]
): Promise<PtiSubmitResponse> {
  if (!draft.signatureUri) {
    throw new Error('A signature is required before submitting.');
  }
  if (!draft.truckId || !draft.shiftDate || !draft.timeZone) {
    throw new Error('Assigned equipment and the inspection day are required. Refresh PTI.');
  }
  const form = new FormData();
  const encoder = new TextEncoder();
  let stringFieldsBytes = 0;
  const appendString = (name: string, value: string) => {
    stringFieldsBytes += encoder.encode(name).byteLength + encoder.encode(value).byteLength;
    form.append(name, value);
  };
  appendString('clientMutationId', draft.clientMutationId);
  appendString('templateId', draft.templateId);
  appendString('type', draft.type satisfies PtiType);
  appendString('truckId', draft.truckId);
  if (draft.trailerId) appendString('trailerId', draft.trailerId);
  if (draft.tripId) appendString('tripId', draft.tripId);
  if (draft.odometer !== null) appendString('odometer', String(draft.odometer));
  appendString('startedAt', draft.startedAt);
  appendString('completedAt', draft.completedAt ?? new Date().toISOString());
  appendString('shiftDate', draft.shiftDate);
  appendString('timeZone', draft.timeZone);
  if (draft.reportContext) appendString('reportContext', JSON.stringify(draft.reportContext));
  if (draft.locationEvidence) appendString('locationEvidence', JSON.stringify(draft.locationEvidence));
  if (draft.clientSignedAt) appendString('clientSignedAt', draft.clientSignedAt);
  if (draft.lat !== null) appendString('lat', String(draft.lat));
  if (draft.lng !== null) appendString('lng', String(draft.lng));
  appendString('items', JSON.stringify(items));
  // Both parts are OPTIONAL on the wire and are appended only when the driver
  // actually produced them (C-65 expand/contract: the server accepts a
  // submission carrying neither, and a server that predates them ignores both).
  // An empty `zoneTimings` is NOT sent — "no zones were timed" is silence, not
  // a measurement of zero.
  //
  // NEITHER part is sent as the draft stores it. `priorReview` is re-derived
  // from the very `items` in this request (F3), so the two halves of the
  // submission can never contradict each other and earn a non-retryable
  // `invalid_prior_review` on a signed DVIR; `zoneTimings` drops any row the
  // driver never closed (F4), because one `clearedAt: null` 400s the whole
  // inspection for the sake of a measurement nobody reads.
  if (draft.priorReview) {
    appendString(
      'priorReview',
      JSON.stringify(resolvePriorReviewForSubmission(draft.priorReview, draft.answers))
    );
  }
  const timings = submittableZoneTimings(draft.zoneTimings);
  if (timings.length > 0) {
    appendString('zoneTimings', JSON.stringify(timings));
  }
  const photos = draft.photos.map((photo, index) => ({
    sectionKey: photo.sectionKey,
    itemKey: photo.itemKey,
    clientMutationId: commandRequestId('upload-photo', draft.clientMutationId, photo.id),
    fileField: `photo_${index}`,
  }));
  if (photos.length > 0) appendString('photos', JSON.stringify(photos));
  const parts = await preparePtiPhotoParts(draft.photos, draft.signatureUri, stringFieldsBytes);
  for (const [index, photo] of photos.entries()) {
    form.append(photo.fileField, parts[index] as unknown as Blob);
  }
  form.append(
    'signature',
    multipartFile(draft.signatureUri, 'signature.png', 'image/png') as unknown as Blob
  );
  return apiRequest('/api/mobile/v1/pti', ptiSubmitResponseSchema, {
    method: 'POST',
    body: form,
  });
}

export async function uploadPtiPhoto(
  inspectionId: string,
  photo: PtiQueuedPhoto,
  clientMutationId: string
): Promise<PtiPhotoResponse> {
  const form = new FormData();
  form.append('inspectionId', inspectionId);
  form.append('sectionKey', photo.sectionKey);
  form.append('itemKey', photo.itemKey);
  form.append('clientMutationId', clientMutationId);
  form.append(
    'file',
    multipartFile(photo.localUri, `${photo.itemKey}.jpg`, 'image/jpeg') as unknown as Blob
  );
  return apiRequest('/api/mobile/v1/pti/photo', ptiPhotoResponseSchema, {
    method: 'POST',
    body: form,
  });
}
