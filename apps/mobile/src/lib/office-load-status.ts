import { z } from 'zod';
import { apiRequest } from './api';
import { currentActorScope, sameActor, type ActorScope } from './actor-scope';

export const officeLoadStatusSchema = z.enum(['Pending', 'InTransit', 'Delivered']);
export type OfficeLoadStatus = z.infer<typeof officeLoadStatusSchema>;

export async function updateOfficeLoadStatus(scope: ActorScope, loadId: string, status: OfficeLoadStatus) {
  if (!sameActor(scope, currentActorScope())) throw new Error('Your workspace changed. Open the load again.');
  const result = await apiRequest('/api/loads', z.object({ id: z.string().min(1) }), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: loadId, status: officeLoadStatusSchema.parse(status) }),
  });
  if (!sameActor(scope, currentActorScope())) throw new Error('Your workspace changed. Refresh the load to check its status.');
  return result;
}
