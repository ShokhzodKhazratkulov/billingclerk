/** Pure source-grounding for model-extracted payment dates. */

const MONTHS = [
  ["January", "Jan"],
  ["February", "Feb"],
  ["March", "Mar"],
  ["April", "Apr"],
  ["May", "May"],
  ["June", "Jun"],
  ["July", "Jul"],
  ["August", "Aug"],
  ["September", "Sep"],
  ["October", "Oct"],
  ["November", "Nov"],
  ["December", "Dec"],
] as const;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A model date is display/dedupe metadata, never settlement truth. Keep it only
 * when the complete calendar day (including its four-digit year) is literally
 * printed in the source. Requiring the year deliberately refuses to decode
 * reference ids such as RBUS-2607-0003-532 or to invent a year for "Jul 09".
 */
export function evidenceDateAppearsInSource(dateISO: string, sourceText: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateISO);
  if (!match || typeof sourceText !== "string" || sourceText.length === 0) return false;
  const [, year, monthPadded, dayPadded] = match;
  const month = Number(monthPadded);
  const day = Number(dayPadded);
  const monthNames = MONTHS[month - 1];
  if (!monthNames || day < 1 || day > 31) return false;

  const monthBare = String(month);
  const dayBare = String(day);
  const numeric = [
    `${year}-${monthPadded}-${dayPadded}`,
    `${year}/${monthPadded}/${dayPadded}`,
    `${monthBare}/${dayBare}/${year}`,
    `${monthPadded}/${dayPadded}/${year}`,
    `${monthBare}-${dayBare}-${year}`,
    `${monthPadded}-${dayPadded}-${year}`,
  ].map(escapeRegex);
  const [longMonth, shortMonth] = monthNames;
  const named = [
    `${shortMonth}\\.?\\s+0?${day}\\s*,?\\s+${year}`,
    `${longMonth}\\s+0?${day}\\s*,?\\s+${year}`,
    `0?${day}\\s+${shortMonth}\\.?\\s+${year}`,
    `0?${day}\\s+${longMonth}\\s+${year}`,
  ];
  // A hyphen is part of common reference identifiers. Excluding it at both
  // edges prevents an ISO-looking substring inside an id from corroborating a
  // payment date.
  const pattern = `(?<![A-Za-z0-9-])(?:${[...numeric, ...named].join("|")})(?![A-Za-z0-9-])`;
  return new RegExp(pattern, "i").test(sourceText);
}
