import "server-only";
/**
 * The ONE place the `roadside-reports` storage namespace segment is spelled
 * (C-17; roadside-report-namespace.test.ts scans src/ for a second copy). The
 * upload route mints the key through mintRoadsideReportKeyPrefix +
 * putDocument (which prefixes `documents/`); the download route proves the
 * stored pointer still lives under THIS org's namespace before it is ever
 * handed to getDocumentUrl (row-scope != pointer-scope, C-6, storage.ts).
 */
import { isOrgNamespacedKey } from "@/lib/storage";

const SEGMENT = "roadside-reports";

/** `roadside-reports/<orgId>/<YYYY>/<MM>` — putDocument's datePrefix. */
export function mintRoadsideReportKeyPrefix(orgId: string, now: Date): string {
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${SEGMENT}/${orgId}/${now.getUTCFullYear()}/${month}`;
}

/** True only for `documents/roadside-reports/<orgId>/…` with no traversal. */
export function isRoadsideReportKey(key: string | null | undefined, orgId: string): boolean {
  return isOrgNamespacedKey(key, orgId, SEGMENT);
}
