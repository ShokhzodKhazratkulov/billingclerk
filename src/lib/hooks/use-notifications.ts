"use client";

/**
 * TanStack layer for FND-2: the rules grid (settings) and the recent
 * deliveries (bell). The rules PATCH returns the fresh grid and invalidates
 * notificationsKeyRoot (C-4). The bell polls every few minutes; alerts are
 * daily, so that is generous.
 */
import { useMutation, useQuery, useQueryClient, type UseMutationOptions } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import type { RuleLike } from "@/lib/notifications/rules";
import type { RulesPatchInput } from "@/lib/notifications/validation";

export type EmailReadiness = { ready: true } | { ready: false; code: string; message: string };
export interface RulesResponse { rules: RuleLike[]; email: EmailReadiness }
export interface DeliveryRow { id: string; kind: string; subjectKey: string; leadDays: number; title: string; body: string; href: string; inApp: boolean; emailStatus: string; recipients: number; sentAt: string }

export const notificationsKeyRoot = ["notifications"] as const;
export const notificationRulesKey = [...notificationsKeyRoot, "rules"] as const;
export const recentNotificationsKey = [...notificationsKeyRoot, "recent"] as const;

export function useNotificationRules() {
  return useQuery<RulesResponse>({ queryKey: notificationRulesKey, queryFn: () => requestJson("/api/notifications/rules") });
}
export function useRecentNotifications(enabled = true) {
  return useQuery<{ items: DeliveryRow[] }>({ queryKey: recentNotificationsKey, queryFn: () => requestJson("/api/notifications/recent"), enabled, refetchInterval: 5 * 60_000 });
}
export function useUpdateNotificationRules(options?: Omit<UseMutationOptions<RulesResponse, Error, RulesPatchInput>, "mutationFn">) {
  const qc = useQueryClient();
  const { onSuccess, ...rest } = options ?? {};
  return useMutation<RulesResponse, Error, RulesPatchInput>({
    mutationFn: (body) => requestJson("/api/notifications/rules", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    onSuccess: (...args) => { qc.invalidateQueries({ queryKey: notificationsKeyRoot }); onSuccess?.(...args); },
    ...rest,
  });
}
