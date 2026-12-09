/** Client-safe PTI policy, including strict parsing of tenant OrgConfig rows. */
import { z } from "zod";
import { DEFAULT_PTI_POLICY, ptiPolicySchema, type PtiPolicy } from "./pti-policy-contract";

export const PTI_SETTING_KEYS = {
  requireDefectPhoto: "pti.requireDefectPhoto",
  policy: "pti.policy",
} as const;

export type PtiSettingKey = (typeof PTI_SETTING_KEYS)[keyof typeof PTI_SETTING_KEYS];

export interface PtiSettings {
  requireDefectPhoto: boolean;
  /** Corrupt stored values keep photos required and remain visible to administrators. */
  invalidKeys: PtiSettingKey[];
  policy: PtiPolicy;
}

export const ptiSettingsPatchSchema = z.object({
  requireDefectPhoto: z.boolean().optional(),
  policy: ptiPolicySchema.omit({ version: true }).optional(),
}).strict().refine((patch) => patch.requireDefectPhoto !== undefined || patch.policy !== undefined, "Choose an inspection setting to change");

export type PtiSettingsPatch = z.infer<typeof ptiSettingsPatchSchema>;

/** Only an explicit, valid false disables the evidence requirement. */
export function parsePtiSettingsRows(
  rows: readonly { key: string; value: string }[],
): PtiSettings {
  const key = PTI_SETTING_KEYS.requireDefectPhoto;
  const raw = new Map(rows.map((row) => [row.key, row.value])).get(key);
  const policyRaw = rows.find((row) => row.key === PTI_SETTING_KEYS.policy)?.value;
  let policy = DEFAULT_PTI_POLICY;
  let invalidPolicy = false;
  if (policyRaw !== undefined) {
    try {
      const parsed = ptiPolicySchema.safeParse(JSON.parse(policyRaw));
      if (parsed.success) policy = parsed.data;
      else invalidPolicy = true;
    } catch { invalidPolicy = true; }
  }
  return {
    requireDefectPhoto: raw !== "false",
    invalidKeys: [
      ...(raw !== undefined && raw !== "true" && raw !== "false" ? [key] : []),
      ...(invalidPolicy ? [PTI_SETTING_KEYS.policy] : []),
    ],
    // A corrupt saved mandatory policy cannot silently become optional.
    policy: invalidPolicy ? { ...DEFAULT_PTI_POLICY, requirement: "required" } : policy,
  };
}
