/** Persistent history contains only canonical static pages. Entity names and
 * record URLs must not survive company/account changes in shared browser storage.
 * Keep the compatibility key and sanitize legacy values on every read/write. */

const KEY = "bc.palette.recents";
const MAX = 6;

export interface RecentEntry {
  /** Where selecting it navigates — the same href the live result would use. */
  href: string;
  /** What to show in the row. */
  label: string;
  /** Which group it came from, for the leading icon. */
  kind: "page" | "load" | "customer" | "driver";
}

type PageDestination = Readonly<{ href: string; label: string }>;

function canonicalPages(value: unknown, pages: readonly PageDestination[]): RecentEntry[] {
  if (!Array.isArray(value)) return [];
  const result: RecentEntry[] = [];
  for (const entry of value) {
    if (!entry || entry.kind !== "page") continue;
    const page = pages.find((candidate) => candidate.href === entry.href);
    if (!page || result.some((recent) => recent.href === page.href)) continue;
    result.push({ href: page.href, label: page.label, kind: "page" });
    if (result.length === MAX) break;
  }
  return result;
}

function persist(entries: RecentEntry[]): void {
  try {
    if (entries.length) window.localStorage.setItem(KEY, JSON.stringify(entries));
    else window.localStorage.removeItem(KEY);
  } catch {
    // Storage can be unavailable; never display unsanitized data as a fallback.
  }
}

/** Returns only known static pages, replacing legacy labels with trusted copy.
 * Best-effort cleanup also removes old tenant data from the compatibility key. */
export function getRecents(pages: readonly PageDestination[]): RecentEntry[] {
  if (typeof window === "undefined") return [];
  let entries: RecentEntry[] = [];
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return [];
    entries = canonicalPages(JSON.parse(raw), pages);
  } catch {
    // Malformed or inaccessible storage behaves as empty history.
  }
  persist(entries);
  return entries;
}

/** Only static pages may be persisted; selecting an entity still sanitizes legacy
 * history. Page labels are reconstructed, never trusted from the caller/storage. */
export function pushRecent(entry: RecentEntry, pages: readonly PageDestination[]): void {
  if (typeof window === "undefined") return;
  persist(canonicalPages([entry, ...getRecents(pages)], pages));
}
