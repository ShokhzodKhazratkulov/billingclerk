import { z } from "zod";
import { CREDIT_LIMIT_MODES } from "@/lib/credit-limit";

export const creditLimitModePatchSchema = z.object({
  mode: z.enum(CREDIT_LIMIT_MODES),
}).strict();
