# Real-server gate: giving the local storage refusal a real object store

Two earlier gate runs (recorded in `docs/handoffs` scratch reports, not this
file) got a real PTI submit all the way past shift-date, prior-review,
template, equipment, and item validation, then stopped at
`503 storage_unconfigured` — `isStorageConfigured()` requires four R2_* env
vars, and there was no way to point the S3 client at a local stand-in without
either sending a request to real Cloudflare R2 or editing tracked code by
hand each time. That gap is closed.

## What changed

`src/lib/storage.ts` gained a `resolveEndpoint()` step used only inside
`client()`:

- `R2_ENDPOINT` unset (every real deployment today): endpoint and
  `forcePathStyle` are byte-identical to before this existed
  (`https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, `forcePathStyle:
  false`).
- `R2_ENDPOINT` set and `VERCEL_ENV !== "production"`: the S3 client points at
  that endpoint instead, with `forcePathStyle: true` (MinIO and most local
  S3-alikes address a bucket as a path segment, not a subdomain).
- `R2_ENDPOINT` set and `VERCEL_ENV === "production"`: `client()` throws
  before constructing an `S3Client` at all. This is a refusal, not a network
  failure — proven in `src/lib/storage.test.ts` by mocking the `S3Client`
  constructor and asserting it is never called.

`isStorageConfigured()` is unchanged: it still checks only the four required
R2_* vars, so a caller's "is storage on" branch does not need to know this
override exists.

## Running a local object store for the gate

```bash
docker run -d --name haulspan-gate-minio -p 9000:9000 -p 9001:9001 \
  -e MINIO_ROOT_USER=gateminio \
  -e MINIO_ROOT_PASSWORD=gateminio-secret \
  minio/minio server /data --console-address ":9001"

docker run --rm --network host --entrypoint /bin/sh minio/mc -c "
  mc alias set gate http://127.0.0.1:9000 gateminio gateminio-secret &&
  mc mb gate/haulspan-gate-bucket
"
```

Then start the local Next dev server (same recipe as the earlier gate runs,
DATABASE_URL pointed at the docker `mobile_gate` Postgres) with four more env
vars added:

```bash
DATABASE_URL="postgresql://postgres:frontend-test-owner@127.0.0.1:5547/mobile_gate" \
BETTER_AUTH_SECRET="local-only-secret-0000000000000000" \
BETTER_AUTH_URL="http://127.0.0.1:3000" \
R2_ENDPOINT="http://127.0.0.1:9000" \
R2_ACCOUNT_ID="gate-local" \
R2_ACCESS_KEY_ID="gateminio" \
R2_SECRET_ACCESS_KEY="gateminio-secret" \
R2_BUCKET="haulspan-gate-bucket" \
npx next dev -p 3100
```

`R2_ACCOUNT_ID` is not read as a real Cloudflare account id when
`R2_ENDPOINT` is set — the override replaces the endpoint URL outright — so
any non-empty string satisfies `isStorageConfigured()`.

## Driving a real PTI submit with curl

Seed a driver-shaped tenant (`seed-driver.mjs` from the earlier gate work),
then free the rig so PTI is directly reachable:
`DELETE FROM "TripLoad" WHERE "orgId"='<seeded orgId>';`

```bash
COOKIE='better-auth.session_token=<token>.<sig>'   # from seed.json, URL-encoded sig
curl "http://127.0.0.1:3100/api/mobile/v1/pti/today?timeZone=America/New_York" \
  -H "Cookie: $COOKIE" > pti-today.json
```

Read `templates[0].sections[*].items[*]` out of that response to build the
`items` JSON array (one `{sectionKey,itemKey,result,note,severity}` per
template item — the server 400s on an incomplete or unknown-key set), then:

```bash
curl -i -X POST "http://127.0.0.1:3100/api/mobile/v1/pti" \
  -H "Cookie: $COOKIE" \
  -F "clientMutationId=$CMID" \
  -F "templateId=$TPL" \
  -F "type=PreTrip" \
  -F "truckId=$TRUCK" \
  -F "startedAt=$NOW" \
  -F "completedAt=$NOW" \
  -F "shiftDate=2026-09-09" \
  -F "timeZone=America/New_York" \
  -F "items=<items.json;type=text/plain" \
  -F "signature=@sig.png;type=image/png"
```

A second POST with the same `clientMutationId` returns `"replayed":true` and
the same inspection id. A `priorReview` part
(`{"inspectionId":...,"dispositions":[{"defectId":...,"disposition":"StillPresent"}]}`)
added to a later submit writes a `PtiPriorReview` row. `POST
/api/mobile/v1/pti/photo` with `inspectionId`, `sectionKey`, `itemKey`,
`clientMutationId`, and a `file` part attaches a `PtiPhoto`.

Every object this route writes lands in MinIO under
`documents/pti/<orgId>/YYYY/MM/<uuid>-<name>` — confirmed with
`mc ls --recursive gate/haulspan-gate-bucket`.

## Stopping

Kill the local Next dev process; leave `haulspan-gate-minio` and
`haulspan-frontend-pg18` running for the next gate run (`docker stop
haulspan-gate-minio` only when the gate program itself is done with it).
