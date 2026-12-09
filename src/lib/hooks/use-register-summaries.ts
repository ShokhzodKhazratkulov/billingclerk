"use client";

/**
 * KPI-strip queries for the register pages. Each key nests under the
 * register's OWN root so every existing mutation invalidation (claims,
 * roadside, accidents, compliance expiring) refreshes the strip too (C-4).
 */
import { useQuery } from "@tanstack/react-query";
import { requestJson } from "./request-json";
import { accidentsKeyRoot } from "./accident-key-root";
import { claimsKeyRoot } from "./claim-keys";
import { complianceExpiringKeyRoot } from "./use-compliance";
import { roadsideKeyRoot } from "./use-roadside";
import type { AccidentsSummary, ClaimsSummary, ComplianceSummaryTx, RoadsideSummary } from "@/lib/register-summaries";

export type { AccidentsSummary, ClaimsSummary, RoadsideSummary };
export interface ComplianceSummary extends ComplianceSummaryTx { docsDue: number; docsExpired: number; docsTruncated: boolean }

export const claimsSummaryKey = [...claimsKeyRoot, "summary"] as const;
export const roadsideSummaryKey = [...roadsideKeyRoot, "summary"] as const;
export const accidentsSummaryKey = [...accidentsKeyRoot, "summary"] as const;
export const complianceSummaryKey = [...complianceExpiringKeyRoot, "summary"] as const;

export const useClaimsSummary = () => useQuery<ClaimsSummary>({ queryKey: claimsSummaryKey, queryFn: () => requestJson("/api/claims/summary") });
export const useRoadsideSummary = () => useQuery<RoadsideSummary>({ queryKey: roadsideSummaryKey, queryFn: () => requestJson("/api/safety/roadside/summary") });
export const useAccidentsSummary = () => useQuery<AccidentsSummary>({ queryKey: accidentsSummaryKey, queryFn: () => requestJson("/api/safety/accidents/summary") });
export const useComplianceSummary = () => useQuery<ComplianceSummary>({ queryKey: complianceSummaryKey, queryFn: () => requestJson("/api/compliance/summary") });
