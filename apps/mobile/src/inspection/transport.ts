import { apiOrigin, authClient } from '@/lib/auth-client';
import { apiRequest, apiRequestError } from '@/lib/api';
import { multipartFile } from '@/lib/multipart-file';
import {
  UPLOAD_DEADLINE_MS,
  withRequestDeadline,
} from '@/lib/request-deadline';
import {
  inspectionTokenSchema,
  stopFeedbackResponseSchema,
} from '@/lib/schemas';
import { conditionsForbidCleanClaim } from '@billingclerk/shared/inspection-shared';
import { liveConditionMarks } from './condition-repository';
import { declaredRemovedConditionMarkIds } from './sign-declaration';
import type { DurableInspectionSession, QueuedDamage, QueuedEvidence } from './repository';

/**
 * The reviewed call sites below are unchanged on purpose: only this helper's
 * BODY moved. It used to return React Native's `{ uri, name, type }` part,
 * which the winter `fetch` this app actually runs on cannot serialize — it
 * threw `Unsupported FormDataPart implementation` while building the request,
 * so every signature and evidence photo died before a socket was opened
 * (C-74). `multipartFile` reads the file and hands over its bytes instead.
 */
function nativeFile(uri: string, name: string, type: string): Blob {
  return multipartFile(uri, name, type) as unknown as Blob;
}

export async function mintInspectionToken(session: DurableInspectionSession) {
  return apiRequest('/api/mobile/v1/inspections', inspectionTokenSchema, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      loadId: session.loadId,
      phase: session.phase,
      vehicleId: session.vehicleId ?? undefined,
      tripScope: session.tripScope ?? undefined,
    }),
  });
}

/**
 * THE UPLOAD DEADLINE, and why it is a wrapper per function rather than a
 * `signal` in the options.
 *
 * These five statements are the app's audited upload boundary, and the release
 * gate pins each one to EXACTLY `method`, `credentials`, `redirect`, `headers`,
 * `body` — `strictProperties` fails on a sixth key, so an `AbortSignal` cannot
 * be handed to them. It also requires each reviewed `fetch` to be awaited
 * DIRECTLY into `const response` inside a function declaration of the pinned
 * name, so the call cannot be raced in place either.
 *
 * So the reviewed functions stay exactly as reviewed and become module-private,
 * and the names every caller imports are rebound below to bounded wrappers. The
 * request itself is not cancelled — see `request-deadline.ts` — but the queue is
 * released, the failure classifies as a transport failure, and the driver is
 * told. Before this, a half-open socket on a photo upload froze the whole sync
 * system until a force-quit.
 */
export {
  boundedUploadEvidence as uploadEvidence,
  boundedUploadDamage as uploadDamage,
  boundedDeleteDamage as deleteDamage,
  boundedSaveInspectionFields as saveInspectionFields,
  boundedSignInspection as signInspection,
};

function boundedUploadEvidence(
  ...args: Parameters<typeof uploadEvidence>
): Promise<string> {
  return withRequestDeadline('/api/inspect/photo', UPLOAD_DEADLINE_MS, () =>
    uploadEvidence(...args)
  );
}

function boundedUploadDamage(
  ...args: Parameters<typeof uploadDamage>
): ReturnType<typeof uploadDamage> {
  return withRequestDeadline('/api/inspect/damage', UPLOAD_DEADLINE_MS, () =>
    uploadDamage(...args)
  );
}

function boundedDeleteDamage(
  ...args: Parameters<typeof deleteDamage>
): Promise<void> {
  return withRequestDeadline('/api/inspect/damage', UPLOAD_DEADLINE_MS, () =>
    deleteDamage(...args)
  );
}

function boundedSaveInspectionFields(
  ...args: Parameters<typeof saveInspectionFields>
): Promise<void> {
  return withRequestDeadline('/api/inspect/save', UPLOAD_DEADLINE_MS, () =>
    saveInspectionFields(...args)
  );
}

function boundedSignInspection(
  ...args: Parameters<typeof signInspection>
): Promise<void> {
  return withRequestDeadline('/api/inspect/sign', UPLOAD_DEADLINE_MS, () =>
    signInspection(...args)
  );
}

async function uploadEvidence(
  token: string,
  item: QueuedEvidence,
  damageId: string | null,
  clientMutationId: string
): Promise<string> {
  const form = new FormData();
  form.append('token', token);
  form.append('file', nativeFile(item.localUri, `${item.angle ?? 'evidence'}.jpg`, 'image/jpeg'));
  form.append('clientMutationId', clientMutationId);
  if (item.angle) form.append('angle', item.angle);
  // The SERVER id of the mark this is a close-up of, resolved by the caller
  // from the mark's remoteId. A local id must never reach the wire.
  if (damageId) form.append('damageId', damageId);
  const response = await fetch(`${apiOrigin}/api/inspect/photo`, {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    headers: { Cookie: authClient.getCookie() },
    body: form,
  });
  if (!response.ok) throw await apiRequestError(response);
  const body: unknown = await response.json();
  if (
    typeof body !== 'object' ||
    body === null ||
    !('photo' in body) ||
    typeof body.photo !== 'object' ||
    body.photo === null ||
    !('id' in body.photo) ||
    typeof body.photo.id !== 'string'
  ) {
    throw new Error('Photo upload returned an invalid response.');
  }
  return body.photo.id;
}

async function uploadDamage(
  token: string,
  item: QueuedDamage,
  anchorPhotoId: string | null,
  clientMutationId: string
): Promise<string> {
  // view/x/y are all-three-or-none at the boundary: the server's zod refine
  // rejects a partial trio outright, and a rejection here is a 400 the driver
  // can never satisfy. enqueueConditionMark refuses to store a partial trio, so
  // this is the second line of defence — drop an incoherent marker and still
  // send the observation. Losing a coordinate beats losing the whole mark.
  const hasMarker = item.view !== null && item.x !== null && item.y !== null;
  const response = await fetch(`${apiOrigin}/api/inspect/damage`, {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Cookie: authClient.getCookie(),
    },
    body: JSON.stringify({
      token,
      code: item.code,
      clientMutationId,
      ...(item.area === null ? {} : { area: item.area }),
      ...(item.note === null ? {} : { note: item.note }),
      ...(hasMarker ? { view: item.view, x: item.x, y: item.y } : {}),
      ...(anchorPhotoId === null ? {} : { anchorPhotoId }),
    }),
  });
  if (!response.ok) throw await apiRequestError(response);
  const body: unknown = await response.json();
  if (
    typeof body !== 'object' ||
    body === null ||
    !('damage' in body) ||
    typeof body.damage !== 'object' ||
    body.damage === null ||
    !('id' in body.damage) ||
    typeof body.damage.id !== 'string'
  ) {
    throw new Error('Damage upload returned an invalid response.');
  }
  return body.damage.id;
}

/**
 * Remove a transmitted condition mark. Idempotent by design: a 404 carrying
 * `damage_not_found` means the row is already gone, which is exactly the state
 * the caller asked for. Treating that as a failure would turn one dropped ACK
 * on a rural connection into a permanently blocked command.
 *
 * A 404 WITHOUT that code is a dead link, not a missing row — it throws, and the
 * sync loop's one-shot token refresh handles it.
 */
async function deleteDamage(token: string, damageId: string): Promise<void> {
  const query = new URLSearchParams({ token, id: damageId });
  const response = await fetch(`${apiOrigin}/api/inspect/damage?${query.toString()}`, {
    method: 'DELETE',
    credentials: 'omit',
    redirect: 'error',
    headers: { Accept: 'application/json', Cookie: authClient.getCookie() },
  });
  if (response.ok) return;
  if (response.status === 404 || response.status === 409) {
    const body: unknown = await response.clone().json().catch(() => null);
    const code =
      typeof body === 'object' && body !== null && 'code' in body ? body.code : null;
    if (code === 'damage_not_found') return;
    // A link created between the server's unlink and its delete. The whole
    // transaction rolled back, so this is genuinely transient — but this route
    // says `code`, and `link_race` is not on the clearing-reason allowlist in
    // `sync-contract.ts`, so it still classifies as `blocked`, which is
    // terminal, and the removed mark would stay on the signed document forever.
    // A plain Error is retryable. Keep it: putting `link_race` on the allowlist
    // instead would need the barrier analysis in that file's header, because
    // `delete-damage` sits UNDER the uploadsDone gate and a refusal there can
    // hold a signature.
    if (code === 'link_race') {
      throw new Error('This condition mark was linked while it was being removed.');
    }
  }
  throw await apiRequestError(response);
}

async function saveInspectionFields(session: DurableInspectionSession): Promise<void> {
  if (!session.token) throw new Error('Inspection token is missing.');
  const response = await fetch(`${apiOrigin}/api/inspect/save`, {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Cookie: authClient.getCookie(),
    },
    body: JSON.stringify({
      token: session.token,
      odometer: session.odometer,
      conditions: session.conditions,
      ...(session.phase === 'Pickup'
        ? { comments: session.comments }
        : { exception: session.comments }),
    }),
  });
  if (!response.ok) throw await apiRequestError(response);
}

async function signInspection(
  session: DurableInspectionSession,
  clientMutationId: string,
  coordinates?: {
    lat: number;
    lng: number;
    capturedAt?: string | null;
    accuracyMeters?: number | null;
  },
  /**
   * The name stamped on the sign COMMAND at finish — the value the driver saw
   * and readiness gated. Null for a command queued by a build that did not
   * stamp one; those fall back to the session, which is what they meant.
   */
  declaredSignerName?: string | null
): Promise<void> {
  /**
   * D-2026-0909-9. This used to read `session.signerName` at send time, which
   * is a fresh read of a store a concurrent writer had regressed: the phone
   * displayed "Test Consignee" and the server stored `consigneeName: "T"`. The
   * command's own stamp wins; the session is the fallback, never the preference.
   */
  const signerName = declaredSignerName?.trim() || session.signerName;
  if (!session.token || !signerName) throw new Error('Inspection is not ready to sign.');
  // SEND-TIME re-check, and it is the layer that actually holds. `finish()`
  // checks at MINT time, but `assertUnsigned` deliberately permits mark edits
  // afterwards — its own comment defends the driver who taps Finish, walks
  // around the nose and sees a cracked headlamp — and `delete-damage` drains at
  // priority 3, ahead of `sign-inspection` at 5. So the last live mark can be
  // gone by the time this request is built.
  //
  // A PLAIN Error is the whole point: `classifySyncFailure`'s non-ApiRequestError
  // branch makes it RETRYABLE, so the command stays alive with a driver-readable
  // message on it. An ApiRequestError would classify as `blocked`, which
  // `claimCommand` refuses for the life of the install — the driver would lose
  // the signature, not merely a retry. `attestNoDamage` and
  // `enqueueConditionMark` call `rearmSignCommand`, so satisfying it sends now
  // rather than after a backoff the driver cannot see.
  //
  // THREE ways of stating the condition, matching `canFinish` exactly (owner
  // ruling, §18 item 10). A ticked visibility chip is a statement — "I could
  // not see all of it" — and it rides `save-fields`, which drains strictly
  // ahead of this command. Refusing it here would strand the honest driver:
  // the clean claim is unavailable while a chip stands, so their only routes to
  // a signature would be retracting the chip or inventing a mark, and a gate
  // paid for in falsified evidence is worse than no gate. What the chip must
  // not do is become a CLEAN claim, and it does not — `attestNoDamage` refuses
  // it, and the server nulls the column if it ever arrives anyway.
  if (
    liveConditionMarks(session).length === 0 &&
    !session.conditionNoDamageAt &&
    !conditionsForbidCleanClaim(session.conditions)
  ) {
    throw new Error("Record the vehicle's condition before signing.");
  }
  const form = new FormData();
  form.append('token', session.token);
  form.append('clientMutationId', clientMutationId);
  // CAPABILITY declaration, never a bypass. A client that sends this speaks the
  // condition contract and can satisfy a server gate; one that does not is
  // exempt from it and behaves exactly as it does today. That exemption is what
  // keeps an older TestFlight binary — and the web capture surface, which sends
  // nothing — from meeting a refusal it has no control to satisfy (C-26).
  form.append('conditionCapture', 'v2');
  if (session.conditionNoDamageAt) {
    form.append('conditionNoDamageAt', session.conditionNoDamageAt);
  }
  // The marks the driver removed before signing, declared HERE — in the
  // performer, from the session this attempt was handed — so the set is the
  // driver's state at the instant of sending rather than whenever the command
  // was minted. The server applies them inside the signing transaction, which
  // is what stops a queued `delete-damage` losing its race with the seal and
  // leaving a removed mark on the signed document (F6).
  //
  // OMITTED when there is nothing to declare, so an ordinary signature puts
  // exactly the bytes on the wire it always did, and an empty declaration and
  // an absent one cannot mean two different things on the server.
  const removedMarkIds = declaredRemovedConditionMarkIds(session);
  if (removedMarkIds.length > 0) {
    form.append('conditionMarksRemoved', JSON.stringify(removedMarkIds));
  }
  if (coordinates) {
    form.append('lat', String(coordinates.lat));
    form.append('lng', String(coordinates.lng));
    // Provenance travels WITH the coordinate or not at all. Sending a fix
    // without its age lets the document present a cached position as a fresh
    // one; the fields are appended only when present so a session written
    // before this build sends exactly what it always did.
    if (coordinates.capturedAt) {
      form.append('locationAt', coordinates.capturedAt);
    }
    if (typeof coordinates.accuracyMeters === 'number') {
      form.append('locationAccuracyM', String(coordinates.accuracyMeters));
    }
  }

  if (session.phase === 'Pickup') {
    if (!session.signatures.consignor || !session.signatures.driver) {
      throw new Error('Both pickup signatures are required.');
    }
    form.append('consignorName', signerName);
    form.append(
      'consignorSignature',
      nativeFile(session.signatures.consignor, 'consignor-signature.png', 'image/png')
    );
    form.append(
      'driverSignature',
      nativeFile(session.signatures.driver, 'driver-signature.png', 'image/png')
    );
  } else {
    if (!session.signatures.consignee) throw new Error('A delivery signature is required.');
    form.append('consigneeName', signerName);
    form.append(
      'consigneeSignature',
      nativeFile(session.signatures.consignee, 'consignee-signature.png', 'image/png')
    );
  }

  const response = await fetch(`${apiOrigin}/api/inspect/sign`, {
    method: 'POST',
    credentials: 'omit',
    redirect: 'error',
    headers: { Cookie: authClient.getCookie() },
    body: form,
  });
  if (!response.ok) {
    // The `link_race` precedent in this file: a refusal the driver CAN satisfy
    // must not be terminal. A bare 422 classifies as `blocked`, which
    // `claimCommand` refuses forever and only the authentication path revives.
    // Shipped AHEAD of the server refusal on purpose — the client defense has to
    // be in the field before anything can send that reason, or the first build
    // that meets it strands the signature.
    if (response.status === 422) {
      const body: unknown = await response.clone().json().catch(() => null);
      const reason =
        typeof body === 'object' && body !== null && 'reason' in body
          ? body.reason
          : null;
      if (reason === 'condition_not_attested') {
        throw new Error("Record the vehicle's condition before signing.");
      }
    }
    throw await apiRequestError(response);
  }
}

export async function submitStopFeedback(
  session: DurableInspectionSession,
  clientMutationId: string
): Promise<string> {
  if (!session.inspectionId || !session.feedback.answer) {
    throw new Error('Stop feedback is not ready to submit.');
  }
  const result = await apiRequest(
    `/api/mobile/v1/loads/${encodeURIComponent(session.loadId)}/feedback`,
    stopFeedbackResponseSchema,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        inspectionId: session.inspectionId,
        phase: session.phase,
        answer: session.feedback.answer,
        notes: session.feedback.notes ?? undefined,
        clientMutationId,
      }),
    }
  );
  return result.feedbackId;
}
