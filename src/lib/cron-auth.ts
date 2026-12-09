import "server-only";

import { bearerMatches } from "@/lib/timing-safe";

/**
 * Authenticate an external cron-job.org request.
 *
 * Cron credentials are accepted only from the Authorization header. Query-string
 * secrets can be retained by proxies and scheduler history, and the retired
 * CRON_SECRET must not remain a second production authority.
 */
export function isCronJobRequestAuthorized(
  request: Pick<Request, "headers">
): boolean {
  return bearerMatches(
    request.headers.get("authorization"),
    process.env.CRON_JOB_KEY
  );
}
