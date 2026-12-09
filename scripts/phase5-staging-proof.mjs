// Phase 5 staging exactly-once proof — runs the driver's ordered sync against a
// LOCAL PRODUCTION BUILD (next start, rls_app role) backed by a Neon branch of
// the production database, then SQL-verifies every server-side effect with the
// owner connection. Never run against production.
//
// Usage:
//   node scripts/phase5-staging-proof.mjs <owner-db-url-file> <api-origin> \
//     <evidence-out> <expected-db-host>
//
// <expected-db-host> is the hostname of the Neon BRANCH endpoint you just
// created (e.g. ep-xxxx.c-4.us-east-1.aws.neon.tech). The script refuses to
// run unless the connection URL's host matches it exactly — the seed WRITES
// tenants, sessions, and loads, so pointing it at production must be
// impossible by accident.
//
// Proves (contract lines 71-79):
//   - duplicate photo / damage / signature / workflow / feedback replays → one row
//   - same-mutation-id different-payload collisions fail visibly (409)
//   - lost acknowledgement (response never read / socket destroyed / mid-flight
//     abort) converges on exactly one record after resend
//   - token expiry mid-queue recovers via re-mint without losing replay identity
//   - session 401, cross-tenant and cross-driver denial
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { randomBytes, webcrypto } from "node:crypto";
import http from "node:http";
import pg from "pg";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

const [, , urlFile, apiOrigin = "http://localhost:3000", evidenceOut = "phase5-evidence.log", expectedDbHost] = process.argv;
if (!urlFile || !expectedDbHost) {
  console.error("usage: node scripts/phase5-staging-proof.mjs <owner-db-url-file> <api-origin> <evidence-out> <expected-db-host>");
  process.exit(2);
}
const OWNER_URL = readFileSync(urlFile, "utf8").trim();
if (/neondb_owner/.test(OWNER_URL) === false) { console.error("owner-db-url-file must be the neondb_owner branch URL"); process.exit(2); }
// Misrun guard: the seed writes tenants/sessions/loads, so the target must be
// the branch endpoint the caller EXPLICITLY named — never whatever happened to
// be in the file. (neondb_owner exists on the production branch too.)
const actualHost = new URL(OWNER_URL).hostname;
if (actualHost !== expectedDbHost) {
  console.error(`refusing: connection host ${actualHost} != expected branch host ${expectedDbHost}`);
  process.exit(2);
}

// The secret may live in any of the env files `next start` loads; search the
// same precedence order AT THE REPO ROOT (this script lives in scripts/).
// Value is used for HMAC only and never printed.
let AUTH_SECRET = process.env.BETTER_AUTH_SECRET ?? null;
for (const f of [".env.production.local", ".env.local", ".env.production", ".env"]) {
  if (AUTH_SECRET) break;
  try {
    const m = readFileSync(new URL(`../${f}`, import.meta.url), "utf8").match(/^BETTER_AUTH_SECRET="?([^"\n]+)"?$/m);
    if (m) AUTH_SECRET = m[1];
  } catch { /* file absent */ }
}
if (!AUTH_SECRET) { console.error("BETTER_AUTH_SECRET not found in any .env file"); process.exit(2); }

const pool = new pg.Pool({ connectionString: OWNER_URL, max: 3 });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

// ── evidence log ────────────────────────────────────────────────────────────
writeFileSync(evidenceOut, `# Phase 5 staging exactly-once proof\n# started ${new Date().toISOString()}\n# api ${apiOrigin}\n\n`);
const results = [];
function log(line) { console.log(line); appendFileSync(evidenceOut, line + "\n"); }
function record(id, desc, pass, detail) {
  results.push({ id, desc, pass });
  log(`${pass ? "PASS" : "FAIL"}  [${id}] ${desc}${detail ? ` — ${detail}` : ""}`);
}

// ── better-auth cookie minting (byte-identical to e2e/seed.ts) ──────────────
async function signSessionCookie(token, secret) {
  const enc = new TextEncoder();
  const key = await webcrypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await webcrypto.subtle.sign("HMAC", key, enc.encode(token));
  return encodeURIComponent(`${token}.${Buffer.from(new Uint8Array(sig)).toString("base64")}`);
}
const COOKIE = "better-auth.session_token";

// ── tiny valid binary fixtures ──────────────────────────────────────────────
const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==", "base64");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

// ── seeding ─────────────────────────────────────────────────────────────────
const runTag = randomBytes(4).toString("hex");
async function seedTenant(label) {
  const email = `p5-${label}-${runTag}@example.test`;
  const org = await prisma.organization.create({ data: { name: `P5 ${label} ${runTag}` } });
  const user = await prisma.user.create({ data: { email, name: `P5 ${label}`, emailVerified: true } });
  await prisma.userOrganization.create({ data: { userId: user.id, orgId: org.id, role: "driver", status: "active" } });
  const driver = await prisma.driver.create({ data: { orgId: org.id, name: `P5 Driver ${label}`, email, marginPercent: 12, type: "Company Driver", status: "Active" } });
  const sessionToken = randomBytes(32).toString("hex");
  await prisma.session.create({ data: { token: sessionToken, userId: user.id, expiresAt: new Date(Date.now() + 86400e3) } });
  const cookie = `${COOKIE}=${await signSessionCookie(sessionToken, AUTH_SECRET)}`;
  return { org, user, driver, cookie, email };
}

const VIN = "1FTFW1ET5DFC10312";
const GROSS = 100000, DRIVER_PAY = 88000; // integer cents
async function seedLoad(orgId, driverId, driverName) {
  return prisma.load.create({
    data: {
      orgId, customerName: "P5 Staging Broker", loadNumber: `P5-${runTag}`,
      origin: "Dallas, TX", destination: "Austin, TX", status: "Pending",
      driverId, driverAssigned: driverName, vin: VIN,
      pickupDate: new Date(),
      financials: { create: { orgId, grossRate: GROSS, driverPay: DRIVER_PAY, netProfit: GROSS - DRIVER_PAY, invoiceStatus: "Pending" } },
    },
  });
}

// ── HTTP helpers ────────────────────────────────────────────────────────────
async function api(path, { cookie, method = "POST", json, form } = {}) {
  const headers = { Accept: "application/json", ...(cookie ? { Cookie: cookie } : {}) };
  let body;
  if (json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(json); }
  else if (form) { body = form; }
  const res = await fetch(`${apiOrigin}${path}`, { method, headers, body, redirect: "manual" });
  let parsed = null;
  try { parsed = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, body: parsed };
}
function photoForm(token, mutationId, angle, bytes = JPEG) {
  const f = new FormData();
  f.append("token", token);
  f.append("clientMutationId", mutationId);
  if (angle) f.append("angle", angle);
  f.append("file", new Blob([bytes], { type: "image/jpeg" }), `${angle ?? "evidence"}.jpg`);
  return f;
}
function signForm(token, mutationId, phase) {
  const f = new FormData();
  f.append("token", token);
  f.append("clientMutationId", mutationId);
  if (phase === "Pickup") {
    f.append("consignorName", "P5 Consignor");
    f.append("consignorSignature", new Blob([PNG], { type: "image/png" }), "consignor-signature.png");
    f.append("driverSignature", new Blob([PNG], { type: "image/png" }), "driver-signature.png");
  } else {
    f.append("consigneeName", "P5 Consignee");
    f.append("consigneeSignature", new Blob([PNG], { type: "image/png" }), "consignee-signature.png");
  }
  return f;
}
const DEVICE = { id: "p5-proof-device-1", platform: "ios", appVersion: "1.0.0" };
function wf(loadId, cookie, command, requestId, extra = {}) {
  return api(`/api/mobile/v1/loads/${loadId}/workflow`, { cookie, json: { command, requestId, device: DEVICE, ...extra } });
}

// Lost-ack variant B: send the request over a raw socket and DESTROY it the
// instant response headers arrive — the server has committed and answered, the
// client never hears it.
function destroyOnResponse(path, cookie, jsonBody) {
  return new Promise((resolve, reject) => {
    const u = new URL(`${apiOrigin}${path}`);
    const payload = JSON.stringify(jsonBody);
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method: "POST", headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload), Accept: "application/json", Cookie: cookie } });
    req.on("response", (res) => { const code = res.statusCode; req.destroy(); resolve({ destroyedAfterStatus: code }); });
    req.on("error", (e) => resolve({ error: String(e.message) }));
    req.end(payload);
    setTimeout(() => reject(new Error("destroyOnResponse timeout")), 15000);
  });
}
// Lost-ack variant C: destroy the socket 150ms after the body is flushed,
// BEFORE any response — the server may or may not commit; the invariant under
// test is that resend converges on exactly one record either way.
function destroyMidFlight(path, cookie, jsonBody) {
  return new Promise((resolve) => {
    const u = new URL(`${apiOrigin}${path}`);
    const payload = JSON.stringify(jsonBody);
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method: "POST", headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload), Accept: "application/json", Cookie: cookie } });
    req.on("error", () => {}); // expected: socket hang up
    req.end(payload);
    setTimeout(() => { req.destroy(); resolve({ destroyed: true }); }, 150);
  });
}

// ── SQL assertion helpers (owner connection — the measurement channel) ──────
async function q(text, params) { const r = await pool.query(text, params); return r.rows; }
const one = async (t, p) => (await q(t, p))[0];

// ── the proof ───────────────────────────────────────────────────────────────
const t0 = Date.now();
try {
  log("== seeding tenants on the branch ==");
  const A = await seedTenant("a");
  const B = await seedTenant("b");
  const load = await seedLoad(A.org.id, A.driver.id, A.driver.name);
  log(`orgA=${A.org.id} driverA=${A.driver.id} load=${load.id}`);
  log(`orgB=${B.org.id} driverB=${B.driver.id}`);

  // 0. auth sanity + 401
  const boot = await api("/api/mobile/v1/bootstrap", { cookie: A.cookie, method: "GET" });
  record("auth-ok", "driver session cookie authenticates bootstrap", boot.status === 200, `status=${boot.status}`);
  const bad = await wf(load.id, `${COOKIE}=garbage.sig`, "acknowledge", `p5-bad-${runTag}-000001`);
  record("auth-401", "garbage session cookie → 401", bad.status === 401, `status=${bad.status}`);

  // cross-tenant / cross-driver denial
  const foreign = await wf(load.id, B.cookie, "acknowledge", `p5-forgn-${runTag}-000001`);
  record("tenant-deny", "driver B (org B) workflow command on load A denied", foreign.status === 404 || foreign.status === 403, `status=${foreign.status} body=${JSON.stringify(foreign.body)}`);
  const foreignMint = await api("/api/mobile/v1/inspections", { cookie: B.cookie, json: { loadId: load.id, phase: "Pickup" } });
  record("tenant-deny-mint", "driver B cannot mint inspection for load A", foreignMint.status === 404, `status=${foreignMint.status}`);

  // 1. workflow: acknowledge + replay + collision
  const W1 = `p5-w1-${runTag}-ack00001`;
  const a1 = await wf(load.id, A.cookie, "acknowledge", W1);
  const a2 = await wf(load.id, A.cookie, "acknowledge", W1);
  const ackRows = await one(`SELECT count(*)::int AS n FROM "LoadWorkflowCommand" WHERE "orgId"=$1 AND "requestId"=$2`, [A.org.id, W1]);
  record("wf-ack", "acknowledge accepted", a1.status === 200 && a1.body?.ok === true, `status=${a1.status}`);
  record("wf-ack-replay", "identical requestId replays (replayed:true), one ledger row", a2.status === 200 && a2.body?.replayed === true && ackRows.n === 1, `replayed=${a2.body?.replayed} rows=${ackRows.n}`);
  const coll = await wf(load.id, A.cookie, "arrive-pickup", W1);
  record("wf-collision", "same requestId, different command → visible failure", coll.status === 409, `status=${coll.status} body=${JSON.stringify(coll.body)}`);

  // 2. arrive-pickup, validate-vin
  const r2 = await wf(load.id, A.cookie, "arrive-pickup", `p5-w2-${runTag}-arrive01`);
  record("wf-arrive", "arrive-pickup accepted", r2.status === 200 && r2.body?.ok === true, `status=${r2.status}`);
  const r3 = await wf(load.id, A.cookie, "validate-vin", `p5-w3-${runTag}-vin00001`, { vin: VIN });
  record("wf-vin", "validate-vin accepted against Load.vin", r3.status === 200 && r3.body?.ok === true, `status=${r3.status} body=${JSON.stringify(r3.body?.workflow ?? r3.body)}`);
  // The P6 normalization trigger mirrors the seeded Load into an Order+Vehicle;
  // validate-vin bound that vehicle to the workflow, and the mint gate requires
  // the same vehicleId from the client (the app sends session.vehicleId).
  const vehicleId = r3.body?.workflow?.vehicleId ?? undefined;

  // 3. mint pickup inspection token (twice — natural idempotency: same inspection)
  const m1 = await api("/api/mobile/v1/inspections", { cookie: A.cookie, json: { loadId: load.id, phase: "Pickup", vehicleId } });
  record("mint", "pickup token minted at VinVerified", m1.status === 200 && !!m1.body?.token, `status=${m1.status} inspectionId=${m1.body?.inspectionId}`);
  const inspectionId = m1.body.inspectionId;
  let token = m1.body.token;
  const m2 = await api("/api/mobile/v1/inspections", { cookie: A.cookie, json: { loadId: load.id, phase: "Pickup", vehicleId } });
  const inspCount = await one(`SELECT count(*)::int AS n FROM "LoadInspection" WHERE "orgId"=$1 AND "loadId"=$2 AND status <> 'Voided'`, [A.org.id, load.id]);
  record("mint-idempotent", "second mint reuses the SAME inspection (rotated token)", m2.status === 200 && m2.body?.inspectionId === inspectionId && inspCount.n === 1, `insp2=${m2.body?.inspectionId} activeRows=${inspCount.n}`);
  token = m2.body.token; // first token was revoked by rotation

  // 4. sign before evidence → 422 gate
  const earlySign = await api("/api/inspect/sign", { form: signForm(token, `p5-s0-${runTag}-early001`, "Pickup") });
  record("sign-gate", "sign before 8 angles → 422 evidence gate", earlySign.status === 422, `status=${earlySign.status}`);

  // 5. photos: 4 angles → expire token → 401-class refusal → re-mint → same
  //    mutation ids complete the queue. Then replay + collision probes.
  const ANGLES = ["odometer", "left", "front", "right", "rear", "top", "keys", "vin"];
  const photoIds = Object.fromEntries(ANGLES.map((a) => [a, `p5-ph-${runTag}-${a}-0001`]));
  for (const angle of ANGLES.slice(0, 4)) {
    const r = await api("/api/inspect/photo", { form: photoForm(token, photoIds[angle], angle) });
    if (r.status !== 200) record(`photo-${angle}`, `photo ${angle} upload`, false, `status=${r.status} ${JSON.stringify(r.body)}`);
  }
  const preExpire = await one(`SELECT count(*)::int AS n FROM "InspectionPhoto" WHERE "inspectionId"=$1 AND phase='Pickup'`, [inspectionId]);
  record("photos-first4", "first 4 angle photos stored", preExpire.n === 4, `rows=${preExpire.n}`);

  await q(`UPDATE "InspectionToken" SET "expiresAt" = now() - interval '1 hour' WHERE token=$1`, [token]);
  const expired = await api("/api/inspect/photo", { form: photoForm(token, photoIds.rear, "rear") });
  record("token-expired", "upload on expired token refused", expired.status >= 400, `status=${expired.status} body=${JSON.stringify(expired.body)}`);
  const m3 = await api("/api/mobile/v1/inspections", { cookie: A.cookie, json: { loadId: load.id, phase: "Pickup", vehicleId } });
  record("token-remint", "re-mint after expiry (same inspection, fresh token)", m3.status === 200 && m3.body?.inspectionId === inspectionId, `status=${m3.status}`);
  token = m3.body.token;
  for (const angle of ANGLES.slice(4)) {
    const r = await api("/api/inspect/photo", { form: photoForm(token, photoIds[angle], angle) });
    if (r.status !== 200) record(`photo-${angle}`, `photo ${angle} upload after re-mint`, false, `status=${r.status} ${JSON.stringify(r.body)}`);
  }
  const afterAll = await one(`SELECT count(*)::int AS n, count(DISTINCT "clientMutationId")::int AS ids FROM "InspectionPhoto" WHERE "inspectionId"=$1 AND phase='Pickup'`, [inspectionId]);
  record("photos-all8", "8 photos, 8 distinct mutation ids after expiry recovery", afterAll.n === 8 && afterAll.ids === 8, `rows=${afterAll.n} ids=${afterAll.ids}`);

  // photo replay: same id + same angle → replayed, still one row
  const pr = await api("/api/inspect/photo", { form: photoForm(token, photoIds.left, "left") });
  const leftRows = await one(`SELECT count(*)::int AS n FROM "InspectionPhoto" WHERE "inspectionId"=$1 AND phase='Pickup' AND "clientMutationId"=$2`, [inspectionId, photoIds.left]);
  record("photo-replay", "duplicate photo mutation id → one row", pr.status === 200 && leftRows.n === 1, `status=${pr.status} replayed=${pr.body?.replayed} rows=${leftRows.n}`);
  // photo lost-ack variant A: response never read
  const laPhoto = `p5-ph-${runTag}-lostack1`;
  await fetch(`${apiOrigin}/api/inspect/photo`, { method: "POST", body: photoForm(token, laPhoto, null) }); // status ignored, body never read
  const pRe = await api("/api/inspect/photo", { form: photoForm(token, laPhoto, null) });
  const laRows = await one(`SELECT count(*)::int AS n FROM "InspectionPhoto" WHERE "inspectionId"=$1 AND phase='Pickup' AND "clientMutationId"=$2`, [inspectionId, laPhoto]);
  record("photo-lostack", "photo lost-ack (response dropped) + resend → one row", pRe.status === 200 && laRows.n === 1, `resendStatus=${pRe.status} replayed=${pRe.body?.replayed} rows=${laRows.n}`);
  // photo collision: same id, different angle
  const pColl = await api("/api/inspect/photo", { form: photoForm(token, photoIds.left, "front") });
  record("photo-collision", "same mutation id, different angle → 409", pColl.status === 409, `status=${pColl.status} body=${JSON.stringify(pColl.body)}`);

  // 6. damage: create + replay + collision + mid-flight-abort convergence
  const D1 = `p5-dm-${runTag}-scratch1`;
  const d1 = await api("/api/inspect/damage", { json: { token, code: "S", clientMutationId: D1 } });
  const d2 = await api("/api/inspect/damage", { json: { token, code: "S", clientMutationId: D1 } });
  const dRows = await one(`SELECT count(*)::int AS n FROM "InspectionDamage" WHERE "inspectionId"=$1 AND phase='Pickup' AND "clientMutationId"=$2`, [inspectionId, D1]);
  record("damage-replay", "duplicate damage mutation id → one row", d1.status === 200 && d2.status === 200 && dRows.n === 1, `s1=${d1.status} s2=${d2.status} rows=${dRows.n}`);
  const dColl = await api("/api/inspect/damage", { json: { token, code: "CR", clientMutationId: D1 } });
  record("damage-collision", "same mutation id, different code → 409", dColl.status === 409, `status=${dColl.status}`);
  const DLA = `p5-dm-${runTag}-midabrt1`;
  await destroyMidFlight("/api/inspect/damage", "", { token, code: "D", clientMutationId: DLA });
  await new Promise((r) => setTimeout(r, 1500)); // let any server-side commit land
  const dRe = await api("/api/inspect/damage", { json: { token, code: "D", clientMutationId: DLA } });
  const dlaRows = await one(`SELECT count(*)::int AS n FROM "InspectionDamage" WHERE "inspectionId"=$1 AND phase='Pickup' AND "clientMutationId"=$2`, [inspectionId, DLA]);
  record("damage-midabort", "mid-flight abort + resend converge on one row", dRe.status === 200 && dlaRows.n === 1, `resend=${dRe.status} replayed=${dRe.body?.replayed} rows=${dlaRows.n}`);

  // 7. save fields (idempotent by construction — run twice)
  const sv1 = await api("/api/inspect/save", { json: { token, odometer: 42000, comments: "phase5 staging proof" } });
  const sv2 = await api("/api/inspect/save", { json: { token, odometer: 42000, comments: "phase5 staging proof" } });
  record("save-idem", "field save is repeatable (status-guarded updateMany)", sv1.status === 200 && sv2.status === 200, `s1=${sv1.status} s2=${sv2.status}`);

  // 8. pickup signature: sign + replay; one signedAt; mutation id recorded
  const S1 = `p5-sg-${runTag}-pickup01`;
  const sg1 = await api("/api/inspect/sign", { form: signForm(token, S1, "Pickup") });
  const sg2 = await api("/api/inspect/sign", { form: signForm(token, S1, "Pickup") });
  const insp = await one(`SELECT status, "pickupClientMutationId" AS mid, "pickupSignedAt" IS NOT NULL AS signed FROM "LoadInspection" WHERE id=$1`, [inspectionId]);
  record("sign-pickup", "pickup signed once", sg1.status === 200 && insp.signed && insp.mid === S1, `s1=${sg1.status} status=${insp.status}`);
  record("sign-pickup-replay", "duplicate pickup sign mutation id → replay, not double-sign", sg2.status === 200 && sg2.body?.replayed === true, `s2=${sg2.status} replayed=${sg2.body?.replayed}`);
  const sgOther = await api("/api/inspect/sign", { form: signForm(token, `p5-sg-${runTag}-pickup02`, "Pickup") });
  record("sign-post-conflict", "second sign with a NEW id after signing → visible conflict", sgOther.status === 409, `status=${sgOther.status}`);

  // 9. feedback replay (driver-only, session-authed)
  const F1 = `p5-fb-${runTag}-yes00001`;
  const f1 = await api(`/api/mobile/v1/loads/${load.id}/feedback`, { cookie: A.cookie, json: { inspectionId, phase: "Pickup", answer: "Yes", clientMutationId: F1 } });
  const f2 = await api(`/api/mobile/v1/loads/${load.id}/feedback`, { cookie: A.cookie, json: { inspectionId, phase: "Pickup", answer: "Yes", clientMutationId: F1 } });
  const fRows = await one(`SELECT count(*)::int AS n FROM "StopExperienceFeedback" WHERE "orgId"=$1 AND "clientMutationId"=$2`, [A.org.id, F1]);
  record("feedback-replay", "duplicate feedback mutation id → one row", f1.status === 200 && f2.status === 200 && f2.body?.replayed === true && fRows.n === 1, `s1=${f1.status} s2=${f2.status} rows=${fRows.n}`);

  // 10. confirm-pickup-inspection: lost-ack variant B (destroy on response headers)
  const W4 = `p5-w4-${runTag}-cnfpick1`;
  const dr = await destroyOnResponse(`/api/mobile/v1/loads/${load.id}/workflow`, A.cookie, { command: "confirm-pickup-inspection", requestId: W4, device: DEVICE });
  const w4re = await wf(load.id, A.cookie, "confirm-pickup-inspection", W4);
  const w4rows = await one(`SELECT count(*)::int AS n FROM "LoadWorkflowCommand" WHERE "orgId"=$1 AND "requestId"=$2`, [A.org.id, W4]);
  record("wf-lostack", "workflow lost-ack (socket destroyed at response) + resend → replay, one row", w4re.status === 200 && w4re.body?.replayed === true && w4rows.n === 1, `destroyed=${JSON.stringify(dr)} resendReplayed=${w4re.body?.replayed} rows=${w4rows.n}`);

  // 11. transit → delivery arrival
  const r5 = await wf(load.id, A.cookie, "start-transit", `p5-w5-${runTag}-transit1`);
  record("wf-transit", "start-transit flips Load Pending → InTransit", r5.status === 200, `status=${r5.status}`);
  const r6 = await wf(load.id, A.cookie, "arrive-delivery", `p5-w6-${runTag}-arrdel01`);
  record("wf-arrive-del", "arrive-delivery accepted", r6.status === 200, `status=${r6.status}`);

  // 12. delivery inspection: mint, 8 photos, sign + replay
  const md = await api("/api/mobile/v1/inspections", { cookie: A.cookie, json: { loadId: load.id, phase: "Delivery", vehicleId } });
  record("mint-delivery", "delivery token minted at DeliveryArrived (same inspection)", md.status === 200 && md.body?.inspectionId === inspectionId, `status=${md.status}`);
  const dToken = md.body.token;
  for (const angle of ANGLES) {
    const r = await api("/api/inspect/photo", { form: photoForm(dToken, `p5-pd-${runTag}-${angle}-1`, angle) });
    if (r.status !== 200) record(`dphoto-${angle}`, `delivery photo ${angle}`, false, `status=${r.status}`);
  }
  const dPhotoRows = await one(`SELECT count(*)::int AS n FROM "InspectionPhoto" WHERE "inspectionId"=$1 AND phase='Delivery'`, [inspectionId]);
  record("dphotos-all8", "8 delivery photos stored", dPhotoRows.n === 8, `rows=${dPhotoRows.n}`);
  const S2 = `p5-sg-${runTag}-deliver1`;
  const dsg1 = await api("/api/inspect/sign", { form: signForm(dToken, S2, "Delivery") });
  const dsg2 = await api("/api/inspect/sign", { form: signForm(dToken, S2, "Delivery") });
  const dInsp = await one(`SELECT status, "deliveryClientMutationId" AS mid, "deliverySignedAt" IS NOT NULL AS signed FROM "LoadInspection" WHERE id=$1`, [inspectionId]);
  record("sign-delivery", "delivery signed once (status Completed)", dsg1.status === 200 && dInsp.signed && dInsp.mid === S2 && dInsp.status === "Completed", `s1=${dsg1.status} status=${dInsp.status}`);
  record("sign-delivery-replay", "duplicate delivery sign → replay", dsg2.status === 200 && dsg2.body?.replayed === true, `s2=${dsg2.status} replayed=${dsg2.body?.replayed}`);

  // 13. confirm-delivery-inspection + complete (twice) — earnings replay parity
  const r7 = await wf(load.id, A.cookie, "confirm-delivery-inspection", `p5-w7-${runTag}-cnfdel01`);
  record("wf-cnf-del", "confirm-delivery-inspection accepted", r7.status === 200, `status=${r7.status}`);
  const W8 = `p5-w8-${runTag}-complete`;
  const c1 = await wf(load.id, A.cookie, "complete", W8);
  const c2 = await wf(load.id, A.cookie, "complete", W8);
  const cRows = await one(`SELECT count(*)::int AS n, min("earningsCents")::int AS cents FROM "LoadWorkflowCommand" WHERE "orgId"=$1 AND "requestId"=$2`, [A.org.id, W8]);
  const finalLoad = await one(`SELECT status FROM "Load" WHERE id=$1`, [load.id]);
  const finalWf = await one(`SELECT state FROM "LoadWorkflow" WHERE "loadId"=$1`, [load.id]);
  record("wf-complete", "complete: Load → Delivered, workflow → Completed, earnings booked once", c1.status === 200 && c1.body?.earningsCents === DRIVER_PAY && finalLoad.status === "Delivered" && finalWf.state === "Completed", `earnings=${c1.body?.earningsCents} load=${finalLoad.status} wf=${finalWf.state}`);
  record("wf-complete-replay", "duplicate complete → replay with identical earnings, one ledger row", c2.status === 200 && c2.body?.replayed === true && c2.body?.earningsCents === DRIVER_PAY && cRows.n === 1, `replayed=${c2.body?.replayed} cents=${c2.body?.earningsCents} rows=${cRows.n}`);

  // 14. whole-journey ledger audit: every requestId exactly once
  const ledger = await q(`SELECT "requestId", command, "stateBefore", "stateAfter", "earningsCents" FROM "LoadWorkflowCommand" WHERE "orgId"=$1 AND "loadId"=$2 ORDER BY "createdAt"`, [A.org.id, load.id]);
  const dupCheck = await one(`SELECT count(*)::int AS n, count(DISTINCT "requestId")::int AS ids FROM "LoadWorkflowCommand" WHERE "orgId"=$1 AND "loadId"=$2`, [A.org.id, load.id]);
  record("ledger-unique", "command ledger: one row per requestId across the whole journey", dupCheck.n === dupCheck.ids && dupCheck.n === 8, `rows=${dupCheck.n} distinct=${dupCheck.ids}`);
  log("\n== full command ledger ==");
  for (const row of ledger) log(`  ${row.requestId}  ${row.command}  ${row.stateBefore}→${row.stateAfter}  earnings=${row.earningsCents ?? "-"}`);

  // 15. R2 keys inventory for cleanup
  const keys = await q(`SELECT "fileKey" AS k FROM "InspectionPhoto" WHERE "inspectionId"=$1
      UNION ALL SELECT "consignorSignatureKey" FROM "LoadInspection" WHERE id=$1 AND "consignorSignatureKey" IS NOT NULL
      UNION ALL SELECT "pickupDriverSignatureKey" FROM "LoadInspection" WHERE id=$1 AND "pickupDriverSignatureKey" IS NOT NULL
      UNION ALL SELECT "consigneeSignatureKey" FROM "LoadInspection" WHERE id=$1 AND "consigneeSignatureKey" IS NOT NULL`, [inspectionId]);
  writeFileSync("tmp-phase5-r2-keys.txt", keys.map((r) => r.k).join("\n") + "\n");
  log(`\nR2 object keys recorded for cleanup: ${keys.length} → tmp-phase5-r2-keys.txt`);
} finally {
  await prisma.$disconnect();
  await pool.end();
}

// ── summary ─────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.pass);
log(`\n== SUMMARY: ${results.length - failed.length}/${results.length} passed in ${((Date.now() - t0) / 1000).toFixed(1)}s ==`);
for (const f of failed) log(`  FAILED: [${f.id}] ${f.desc}`);
process.exit(failed.length ? 1 : 0);
