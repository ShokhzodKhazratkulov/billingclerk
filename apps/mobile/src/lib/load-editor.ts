import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiRequest } from '@/lib/api';
import { ApiRequestError } from '@/lib/api-error';
import { currentActorScope, sameActor, type ActorScope } from './actor-scope';
import {
  loadEditorResponseSchema,
  type LoadEditorRecord,
  type LoadEditorWriteBody,
} from './load-editor-contract';

export interface LoadEditorQuery {
  id?: string;
  loadNumber?: string;
  customerQuery?: string;
}

export function fetchLoadEditor(query: LoadEditorQuery = {}) {
  const params = new URLSearchParams();
  if (query.id) params.set('id', query.id);
  if (query.loadNumber) params.set('loadNumber', query.loadNumber.trim());
  if (query.customerQuery) params.set('customerQuery', query.customerQuery);
  return apiRequest(`/api/mobile/v1/loads/editor${params.size ? `?${params}` : ''}`, loadEditorResponseSchema);
}

export function useLoadEditor(scope: string, loadId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['mobile-load-editor', scope, loadId ?? 'new'],
    queryFn: () => fetchLoadEditor({ id: loadId }),
    enabled,
    // A fresh form must not seed from a past editing session.
    staleTime: 0,
  });
}

export function useEditorCustomers(scope: string, customerQuery: string, enabled: boolean) {
  return useQuery({
    queryKey: ['mobile-load-editor-customers', scope, customerQuery],
    queryFn: () => fetchLoadEditor({ customerQuery }),
    enabled,
  });
}

const writeResponseSchema = z.object({ id: z.string().min(1) });
export type CreateLoadOutcome =
  | { kind: 'saved'; id: string }
  | { kind: 'existing'; load: LoadEditorRecord };

function assertEditorActor(scope: ActorScope) {
  if (!sameActor(scope, currentActorScope())) {
    throw new Error('Your workspace changed. Open the load editor again before saving.');
  }
}

/**
 * No queued POSTs. Every attempt, including after a lost response, checks the
 * SAME exact reference first. The database unique key arbitrates a race with
 * the original request still committing. An existing row is a review outcome,
 * never claimed to be this submission's success.
 */
export async function createOperationalLoad(body: LoadEditorWriteBody, scope: ActorScope, onPostStarted?: () => void): Promise<CreateLoadOutcome> {
  assertEditorActor(scope);
  const reference = body.loadNumber?.trim();
  if (!reference) throw new Error('A unique load or order reference is required.');
  const existing = await fetchLoadEditor({ loadNumber: reference });
  assertEditorActor(scope);
  if (existing.load) return { kind: 'existing', load: existing.load };
  try {
    onPostStarted?.();
    const saved = await apiRequest('/api/loads', writeResponseSchema, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, loadNumber: reference }),
    });
    assertEditorActor(scope);
    return { kind: 'saved', id: saved.id };
  } catch (error) {
    // A concurrent create can win after the read above. A non-reference 409
    // (credit/source-document/workflow guard) keeps the original server error.
    if (error instanceof ApiRequestError && error.status === 409) {
      assertEditorActor(scope);
      const recovered = await fetchLoadEditor({ loadNumber: reference });
      assertEditorActor(scope);
      if (recovered.load) return { kind: 'existing', load: recovered.load };
    }
    throw error;
  }
}

export async function updateOperationalLoad(body: LoadEditorWriteBody, scope: ActorScope) {
  assertEditorActor(scope);
  if (!body.id) throw new Error('A load ID is required.');
  const result = await apiRequest('/api/loads', writeResponseSchema, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  assertEditorActor(scope);
  return result;
}

export const LOAD_EDITOR_INVALIDATION_KEYS = [
  'mobile-loads', 'mobile-load-editor', 'mobile-load-editor-customers',
  'mobile-drivers', 'mobile-bootstrap', 'mobile-trip-work',
  'mobile-finance-summary', 'mobile-finance-load',
  'mobile-operations-inbox', 'mobile-operations-exceptions', 'mobile-operations-activity',
] as const;

export function useLoadEditorMutations(scope: ActorScope, onCreatePostStarted?: () => void) {
  const queryClient = useQueryClient();
  // Refetch after errors too: a timeout or an unreadable response can follow a
  // committed write. No optimistic dollar payload ever enters a cents cache.
  const onSettled = async () => {
    await Promise.all(LOAD_EDITOR_INVALIDATION_KEYS.map((key) =>
      queryClient.invalidateQueries({ queryKey: [key] })
    ));
  };
  const create = useMutation({ mutationFn: (body: LoadEditorWriteBody) => createOperationalLoad(body, scope, onCreatePostStarted), retry: false, networkMode: 'always', onSettled });
  const update = useMutation({ mutationFn: (body: LoadEditorWriteBody) => updateOperationalLoad(body, scope), retry: false, networkMode: 'always', onSettled });
  return { create, update };
}
