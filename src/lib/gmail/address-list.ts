/**
 * Conservative RFC mailbox-list projection for reply recipients.
 *
 * Gmail exposes address headers as display strings. Reply actions must never
 * treat an email-looking display name or comment as another recipient, so this
 * parser accepts only an entire bare addr-spec or the addr-spec inside angle
 * brackets. Unsupported/malformed mailbox syntax is omitted instead of
 * guessing an address.
 *
 * This module intentionally has zero server imports because reply-draft.ts is
 * used by a client component.
 */

const DOT_ATOM =
  "[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+";
const DOMAIN_LABEL = "[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?";
const ADDR_SPEC = new RegExp(
  `^${DOT_ATOM}@${DOMAIN_LABEL}(?:\\.${DOMAIN_LABEL})*$`
);

function normalizeAddrSpec(value: string): string | null {
  const candidate = value.trim();
  if (
    candidate.length < 3 ||
    candidate.length > 254 ||
    !ADDR_SPEC.test(candidate)
  ) {
    return null;
  }
  return candidate.toLowerCase();
}

function splitMailboxList(value: string): string[] {
  const entries: string[] = [];
  let start = 0;
  let quoted = false;
  let escaped = false;
  let commentDepth = 0;
  let angleDepth = 0;

  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if ((quoted || commentDepth > 0) && character === "\\") {
      escaped = true;
      continue;
    }
    if (commentDepth > 0) {
      if (character === "(") commentDepth += 1;
      else if (character === ")") commentDepth -= 1;
      continue;
    }
    if (!quoted && character === "(") {
      commentDepth = 1;
      continue;
    }
    if (!quoted && character === ")") return [];
    if (character === '"') {
      quoted = !quoted;
      continue;
    }
    if (quoted) continue;
    if (character === "<") {
      if (angleDepth !== 0) return [];
      angleDepth = 1;
      continue;
    }
    if (character === ">") {
      if (angleDepth === 0) return [];
      angleDepth = 0;
      continue;
    }
    if (angleDepth === 0 && (character === "," || character === ";")) {
      entries.push(value.slice(start, index));
      start = index + 1;
    }
  }
  if (quoted || escaped || commentDepth !== 0 || angleDepth !== 0) return [];
  entries.push(value.slice(start));
  return entries;
}

function withoutComments(value: string): string | null {
  let result = "";
  let quoted = false;
  let escaped = false;
  let commentDepth = 0;

  for (const character of value) {
    if (escaped) {
      if (commentDepth === 0) result += character;
      escaped = false;
      continue;
    }
    if (character === "\\") {
      if (quoted || commentDepth > 0) {
        escaped = true;
        if (commentDepth === 0) result += character;
        continue;
      }
    }
    if (commentDepth > 0) {
      if (character === "(") commentDepth += 1;
      else if (character === ")") commentDepth -= 1;
      continue;
    }
    if (!quoted && character === "(") {
      commentDepth = 1;
      continue;
    }
    if (!quoted && character === ")") return null;
    if (character === '"') quoted = !quoted;
    result += character;
  }

  return quoted || commentDepth !== 0 || escaped ? null : result;
}

function topLevelAngleAddress(value: string): string | null {
  let quoted = false;
  let escaped = false;
  let open = -1;
  let address: string | null = null;
  let closedAt = -1;

  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quoted && character === "\\") {
      escaped = true;
      continue;
    }
    if (character === '"') {
      quoted = !quoted;
      continue;
    }
    if (quoted) continue;
    if (character === "<") {
      if (open !== -1 || address !== null) return null;
      open = index;
      continue;
    }
    if (character === ">") {
      if (open === -1) return null;
      address = normalizeAddrSpec(value.slice(open + 1, index));
      if (!address) return null;
      open = -1;
      closedAt = index;
    }
  }

  if (
    quoted ||
    open !== -1 ||
    (closedAt !== -1 && value.slice(closedAt + 1).trim() !== "")
  ) {
    return null;
  }
  return address;
}

function removeGroupName(value: string): string {
  let quoted = false;
  let escaped = false;
  let colon = -1;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quoted && character === "\\") {
      escaped = true;
      continue;
    }
    if (character === '"') {
      quoted = !quoted;
      continue;
    }
    if (!quoted && character === ":") colon = index;
  }
  return colon === -1 ? value : value.slice(colon + 1);
}

export function parseMailboxAddresses(
  value: string | null | undefined
): string[] {
  if (!value || /[\r\n\0]/.test(value)) return [];

  const seen = new Set<string>();
  const result: string[] = [];
  for (const rawEntry of splitMailboxList(value)) {
    const uncommented = withoutComments(rawEntry);
    if (uncommented === null) continue;
    const entry = uncommented.trim();
    if (!entry) continue;

    const angleAddress = topLevelAngleAddress(entry);
    const address =
      angleAddress ??
      (entry.includes("<") || entry.includes(">")
        ? null
        : normalizeAddrSpec(removeGroupName(entry)));
    if (address && !seen.has(address)) {
      seen.add(address);
      result.push(address);
    }
  }
  return result;
}
