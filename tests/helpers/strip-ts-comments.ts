/**
 * Tokenizer-lite comment strip for SOURCE-SCAN guards (C-62): blanks `//`
 * and `/* … *\/` comments with spaces (offsets preserved) while leaving
 * string/template-literal BODIES intact — a `//` INSIDE a string (a URL, a
 * SQL comment marker in a tagged template, a path) is not a comment and
 * must never blank the rest of a real statement on the same line. Shared
 * by roadside-lock-order, roadside-single-writer, roadside.zero-import and
 * roadside-report-namespace (panel L2-F5); originally the lock-order
 * test's local helper (copied from trips/lock-order.test.ts).
 */
export function stripTsComments(source: string): string {
  const out = source.split("");
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      i += 1;
      while (i < source.length && source[i] !== ch) {
        if (source[i] === "\\") i += 1;
        i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") out[i++] = " ";
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? source.length : end + 2;
      while (i < stop) {
        if (source[i] !== "\n") out[i] = " ";
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return out.join("");
}
