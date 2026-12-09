/**
 * Effective rules = the DEFAULT set overlaid by stored rows (FND-2). PURE,
 * ZERO-SERVER-IMPORT: the settings grid renders from the same fold the
 * dispatcher decides with, so what the operator sees is what fires.
 */
import { DEFAULT_LEAD_DAYS, LEAD_DAY_OPTIONS, NOTIFICATION_CHANNELS, NOTIFICATION_KINDS, type LeadDays, type NotificationChannel, type NotificationKind } from "./vocabulary";

export interface RuleLike { kind: NotificationKind; channel: NotificationChannel; leadDays: LeadDays; enabled: boolean }
export const ruleKey = (kind: string, channel: string, leadDays: number) => `${kind}|${channel}|${leadDays}`;

/** Every (kind × channel × option) with its effective `enabled`. */
export function effectiveRules(rows: readonly RuleLike[]): RuleLike[] {
  const stored = new Map(rows.map((r) => [ruleKey(r.kind, r.channel, r.leadDays), r.enabled]));
  const out: RuleLike[] = [];
  for (const kind of NOTIFICATION_KINDS) for (const channel of NOTIFICATION_CHANNELS) for (const leadDays of LEAD_DAY_OPTIONS) {
    const enabled = stored.get(ruleKey(kind, channel, leadDays)) ?? DEFAULT_LEAD_DAYS.includes(leadDays);
    out.push({ kind, channel, leadDays, enabled });
  }
  return out;
}

/** The lead days that fire for a kind on ANY channel, largest first. */
export function activeLeadDays(rules: readonly RuleLike[], kind: NotificationKind): LeadDays[] {
  const set = new Set<LeadDays>();
  for (const r of rules) if (r.kind === kind && r.enabled) set.add(r.leadDays);
  return [...set].sort((a, b) => b - a);
}

/** Which channels are on for (kind, leadDays). */
export function channelsFor(rules: readonly RuleLike[], kind: NotificationKind, leadDays: LeadDays): NotificationChannel[] {
  return NOTIFICATION_CHANNELS.filter((c) => rules.some((r) => r.kind === kind && r.channel === c && r.leadDays === leadDays && r.enabled));
}
