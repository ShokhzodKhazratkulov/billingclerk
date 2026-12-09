import { z } from 'zod';
import { apiRequest } from '@/lib/api';

const photoReceipts = z.array(z.object({ id: z.string().min(1), clientMutationId: z.string().min(1) }));
const responseSchema = z.union([
  z.object({
    ok: z.literal(true), inspection: z.object({ id: z.string().min(1) }),
    replacementClientMutationId: z.null(), photos: photoReceipts,
  }),
  z.object({
    ok: z.literal(true), inspection: z.null(),
    replacementClientMutationId: z.string().min(1).max(120).regex(/^[A-Za-z0-9._:-]+$/),
    photos: photoReceipts.length(0),
  }),
]);

export type PtiReopenResponse = z.infer<typeof responseSchema>;

/** A POST fence is durable permission to replace an unaccepted submission.
 * A missing row from a GET is never sufficient: an older request may arrive later. */
export function authorizePtiReopen(clientMutationId: string): Promise<PtiReopenResponse> {
  return apiRequest('/api/mobile/v1/pti/reopen', responseSchema, {
    method: 'POST', body: JSON.stringify({ clientMutationId }),
  });
}
