#!/usr/bin/env node
/**
 * PR-8 — LIVE OCR PROBE for the owner's Azure AI Foundry Mistral OCR deployment. Standalone node
 * (plain fetch, no imports). It nails the exact working URL + auth header BEFORE the real run, then
 * ocr-extract.ts's default path constant is set to whatever this proves.
 *
 * WHAT IT DOES: reads the endpoint + key + model from env, POSTs a TINY embedded 1×1 PNG data URL to
 * the OCR endpoint across a small matrix of {path} × {header style}, and prints the HTTP status +
 * first 300 chars of body for each attempt. STOPS at the first HTTP 200. NEVER prints any env value
 * (not the key, not the endpoint) — only the path suffix, which key NAME was used, the header style,
 * the status, and the body head.
 *
 * ENV (matches the shipped ocr-extract.ts contract):
 *   - endpoint: AZURE_ENDPOINT_KEY ?? MISTRAL_OCR_ENDPOINT  (the owner's Vercel stores the URL in the
 *     misnamed AZURE_ENDPOINT_KEY; either may be the full OCR URL OR the resource ROOT).
 *   - key:      MISTRAL_OCR_KEY  (the real API key).
 *   - model:    MISTRAL_OCR_MODEL  (default "mistral-ocr-4-0").
 *
 * PATH RESOLUTION: if the endpoint's path already contains "ocr", it is used AS-IS (a full URL) and
 * the path matrix collapses to that one URL. Otherwise each candidate path is appended to the root.
 *
 * Run: npx dotenv-cli -e .env.local -- node tmp-azure-probe.mjs
 */

const endpointRaw = (process.env.AZURE_ENDPOINT_KEY ?? process.env.MISTRAL_OCR_ENDPOINT ?? "").trim();
const apiKey = process.env.MISTRAL_OCR_KEY ?? "";
const model = (process.env.MISTRAL_OCR_MODEL ?? "").trim() || "mistral-ocr-4-0";

if (!endpointRaw || !apiKey) {
  console.error(
    "❌ Set the endpoint (AZURE_ENDPOINT_KEY or MISTRAL_OCR_ENDPOINT) and MISTRAL_OCR_KEY, then re-run."
  );
  process.exit(1);
}

// A trivial 1×1 transparent PNG (base64) — enough bytes for the OCR route to accept + respond.
const PNG_1x1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const dataUrl = `data:image/png;base64,${PNG_1x1}`;

/** Candidate OCR routes to try against a resource ROOT (probe-confirmed working: the first one). */
const CANDIDATE_PATHS = ["/providers/mistral/azure/ocr", "/v1/ocr", "/models/v1/ocr"];

/** Build the list of URLs to probe. If the endpoint already names "ocr" in its path it is a full
 *  URL → probe it alone; otherwise append each candidate path to the trimmed root. */
function buildUrls(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return [{ label: "(raw, not a URL)", url: raw }];
  }
  if (u.pathname.toLowerCase().includes("ocr")) {
    return [{ label: "(full URL, as-is)", url: raw }];
  }
  const base = raw.replace(/\/+$/, "");
  return CANDIDATE_PATHS.map((p) => ({ label: p, url: `${base}${p}` }));
}

/** The auth header styles to try, in order. */
const HEADER_STYLES = [
  { name: "Authorization: Bearer", headers: (k) => ({ Authorization: `Bearer ${k}` }) },
  { name: "api-key", headers: (k) => ({ "api-key": k }) },
];

const requestBody = {
  model,
  document: { type: "image_url", image_url: dataUrl },
};

function bodyHead(text) {
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

const urls = buildUrls(endpointRaw);
console.log(`Probing OCR — model="${model}", ${urls.length} path(s) × ${HEADER_STYLES.length} header style(s).`);
console.log("(env values are never printed)\n");

let done = false;
for (const { label, url } of urls) {
  if (done) break;
  for (const style of HEADER_STYLES) {
    if (done) break;
    let status = "ERR";
    let head = "";
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...style.headers(apiKey) },
        body: JSON.stringify(requestBody),
      });
      status = String(res.status);
      head = bodyHead(await res.text());
      if (res.status === 200) done = true;
    } catch (e) {
      head = `fetch threw: ${e instanceof Error ? e.message : String(e)}`;
    }
    console.log(`path=${label} key=MISTRAL_OCR_KEY header="${style.name}" → HTTP ${status}`);
    console.log(`  body: ${head}\n`);
  }
}

if (done) {
  console.log("✅ Got a 200 — the last path+header printed above is the working combo. Bake it into ocr-extract.ts.");
} else {
  console.log("⚠ No 200. Try a different path/header, verify the key, or ask the owner for the exact Target URI.");
}
