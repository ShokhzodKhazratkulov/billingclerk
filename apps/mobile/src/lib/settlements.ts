import { apiRequest } from '@/lib/api';
import {
  latestSettlementResponseSchema,
  type LatestSettlementResponse,
} from '@/lib/schemas';

export function latestSettlementQueryKey(authenticationKey: string | null) {
  return ['mobile-settlement-latest', authenticationKey] as const;
}

export function fetchLatestSettlement(): Promise<LatestSettlementResponse> {
  return apiRequest(
    '/api/mobile/v1/settlements/latest',
    latestSettlementResponseSchema
  );
}
