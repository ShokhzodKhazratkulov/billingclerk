/**
 * VIN presentation on the native app.
 *
 * The driver sees the whole VIN. They need it: gate passes and lot tickets are
 * checked against 17 characters, a bill of lading is matched against 17, and a
 * damage claim is argued over 17. An app that shows six of them makes the
 * driver photograph the windshield and read the rest off the picture, which is
 * slower than showing it and produces no record.
 *
 * This module used to withhold the full VIN from drivers entirely. The argument
 * was narrow and correct on its own terms — `validate-vin` asks the driver to
 * read the VIN off the car, so putting the expected VIN on the same phone turns
 * the observation into theatre — but it was applied to the whole app rather than
 * to the one screen it describes. The withholding therefore belongs to a
 * SURFACE, not to a role: the VIN capture sheet must not display the expected
 * value, and every other surface should.
 *
 * That boundary is enforced where it lives, in the client, by
 * `apps/mobile/src/components/vin-capture-blindness.test.ts` — the wire carries
 * the full VIN to every role, so a server-side role check here would only
 * recreate the same over-broad rule one layer down.
 *
 * This module has no imports on purpose. It is read by an API route today and
 * belongs to a contract the client also reasons about, so it must never acquire
 * a server-tainted dependency (defect class C-8).
 */

/**
 * The last six VIN characters — the serial portion — or null when there is no
 * such thing. Separators are stripped so a hyphenated or spaced VIN yields the
 * same six characters as a clean one; anything shorter than six characters has
 * no "last six" to show and returns null rather than leaking a short value that
 * a caller would render as if it were the standard identifier.
 *
 * Still emitted alongside the full VIN because dense surfaces — a nine-row
 * manifest, a search result, a waiver row — identify a car by its serial, and
 * seventeen characters in a list is worse at that job than six.
 */
export function vinLastSix(raw: string | null | undefined): string | null {
  const normalized = (raw ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  return normalized.length >= 6 ? normalized.slice(-6) : null;
}
