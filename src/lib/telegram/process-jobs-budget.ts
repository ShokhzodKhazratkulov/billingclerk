import { MAX_RATE_CONFIRMATION_PAGES } from "@/lib/ai/parse-document";

export const PROCESS_JOBS_MAX_DURATION_SECONDS = 300;
export const ROUTE_WORK_DEADLINE_MS =
  PROCESS_JOBS_MAX_DURATION_SECONDS * 1_000 - 15_000;
export const BASE_BACKOFF_MS = 60_000;
const MAX_BACKOFF_MS = 30 * 60_000;

// A standalone unit reserves metadata (15s), body (30s), concurrent Gemini
// reads (22s), object storage (20s), reply (10s), and tenant settlement margin.
// Albums reserve each sequential two-file download chunk plus the same bounded
// parse/storage/reply work. Deterministic over-limit input still needs a reply
// and durable failure settlement.
export const INGESTION_UNIT_RESERVATION_MS = 110_000;
const ALBUM_DOWNLOAD_CHUNK_RESERVATION_MS = 45_000;
const ALBUM_PARSE_AND_SETTLE_RESERVATION_MS = 75_000;
const PERMANENT_INPUT_SETTLE_RESERVATION_MS = 20_000;

/** Exponential retry delay with ±10% jitter and a true 30-minute ceiling. */
export function backoffMs(attempt: number, rand = Math.random): number {
  const exp = BASE_BACKOFF_MS * 2 ** Math.max(0, attempt - 1);
  const jitter = 1 + (rand() * 0.2 - 0.1);
  return Math.min(MAX_BACKOFF_MS, Math.round(exp * jitter));
}

/** Number of minimum-size units that can begin before the route deadline. */
export function ingestionUnitCapacity(nowMs: number, deadlineAtMs: number): number {
  return Math.max(
    0,
    Math.floor((deadlineAtMs - nowMs) / INGESTION_UNIT_RESERVATION_MS)
  );
}

/** Worst-case reservation for the exact work-unit shape. */
export function ingestionUnitReservationMs(
  pageCount: number,
  isAlbum: boolean
): number {
  if (!isAlbum) return INGESTION_UNIT_RESERVATION_MS;
  const boundedPages = Math.max(1, Math.ceil(pageCount));
  if (boundedPages > MAX_RATE_CONFIRMATION_PAGES) {
    return PERMANENT_INPUT_SETTLE_RESERVATION_MS;
  }
  return (
    Math.ceil(boundedPages / 2) * ALBUM_DOWNLOAD_CHUNK_RESERVATION_MS +
    ALBUM_PARSE_AND_SETTLE_RESERVATION_MS
  );
}

/** Rotate a stable tenant list each cron minute to prevent deadline starvation. */
export function rotateOrganizationsForFairness<T>(
  items: readonly T[],
  nowMs: number,
  bucketMs = 60_000
): T[] {
  if (items.length < 2) return [...items];
  const start = Math.floor(nowMs / bucketMs) % items.length;
  return [...items.slice(start), ...items.slice(0, start)];
}
