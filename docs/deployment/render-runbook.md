# Deploying AbfallRadar to Render

The first public deployment: the website as a Render **Static Site**, the API as a Render **Node Web
Service**, both on the free plan.

`render.yaml` at the repository root is the declared configuration. It provisions nothing on its own —
someone has to apply it from the dashboard — and it carries two placeholder URLs that have to be
replaced once Render assigns real ones.

> **Read the free-plan section before you rely on this.** The free API sleeps, and one product
> guarantee cannot survive that.

---

## What is deployed, and what is not

| | |
| --- | --- |
| **Website** | Static files from `apps/web/dist`. No server. |
| **API** | One Node process serving `/health`, `/ready` and `/api/v1/*`. |
| **Database** | **None in the pilot.** The blueprint selects local mode. See [source storage](source-storage.md) for the separately verified PostgreSQL path. User settings stay in the browser. |
| **Background jobs** | None in the Render pilot. The separate [Actions refresh](source-refresh.md) is disabled by default and requires an approved shared database. |
| **Secrets** | **None.** Every value below is public by nature. The website's API origin is inlined into a bundle anyone can read, so nothing confidential may ever be set on the static site. |
| **Extension** | Not deployed here. It is built and loaded separately; see the last section. |

The API writes nothing to disk at runtime. Its only state is an in-memory cache, so a restart on an
empty filesystem is an ordinary cold start: the first request re-reads the official source. Verified
locally — see *Verification already performed*.

---

## Two different switches

Render has **two** independent controls over when something deploys, and turning off the wrong one
leaves the other enabled.

| Control | Where it lives | What it governs | Setting for this pilot |
| --- | --- | --- | --- |
| **Blueprint Auto Sync** | On the Blueprint, in the dashboard | Whether a push that changes `render.yaml` re-applies it to the resources it declares — including creating, updating or changing their settings | **Disable it** after the first apply |
| **Per-service deploy trigger** | Each service (`autoDeployTrigger` in `render.yaml`) | Whether a push to the branch redeploys **that service's code** | `off` for both, declared in the file |

Auto Sync is **enabled by default** and is *not* covered by the per-service trigger. Setting
`autoDeployTrigger: off` on both services does **not**, on its own, prevent a Blueprint-driven change
from being applied. If you want every rollout to be deliberate, you must disable Auto Sync too.

With both off, nothing deploys unless you:

- press **Manual Deploy** on a service (deploys that service's code), or
- press **Sync** on the Blueprint (re-applies `render.yaml` to the resources).

## Creating the services

One procedure: apply the Blueprint, then fill in the two URLs it could not know in advance.

### 1. Apply the Blueprint

In the dashboard: **New → Blueprint**, pick this repository and branch `main`. Render reads
`render.yaml` and creates **both** services in one step. Do not create them individually — the file is
the declaration, and hand-made services would drift from it.

Both are created with placeholder URLs pointing at `REPLACE-ME` hosts. That is expected: neither real
URL exists until Render has assigned it.

### 2. Disable Blueprint Auto Sync

On the Blueprint's page, turn **Auto Sync** off. From here on, `render.yaml` is applied only when you
press **Sync**.

### 3. Note both assigned URLs

Each service page shows its URL, for example:

- API: `https://abfall-radar-api.onrender.com`
- Website: `https://abfall-radar-web.onrender.com`

### 4. Replace both placeholders

Edit `render.yaml` on the branch and replace the two `REPLACE-ME` values with the real URLs:

| In `render.yaml` | Set to |
| --- | --- |
| `CORS_ALLOWED_ORIGINS` (API service) | the **website's** URL |
| `VITE_API_BASE_URL` (static site) | the **API's** URL |

Commit and push. **Nothing happens yet** — Auto Sync is off.

### 5. Apply them, deliberately

Press **Sync** on the Blueprint.

Syncing re-applies `render.yaml` **and redeploys the services it changed**, so the new configuration is
actually in effect. That is what a sync does; it is not an "apply the variables, then deploy separately"
sequence. For these two changes it means:

| Service | What the sync causes | Why that is what is needed |
| --- | --- | --- |
| **API** | The service redeploys, so the process **restarts** | `CORS_ALLOWED_ORIGINS` is read at startup, so a restart is exactly what puts the new value into effect. |
| **Website** | The service redeploys, so the site is **rebuilt** | `VITE_API_BASE_URL` is compiled into the bundle. A restart would change nothing — the files have to be built again, and a redeploy of a static site is a build. |

`autoDeployTrigger: "off"` does not prevent this. It governs deploys triggered by a **push to the
branch**, not deploys triggered by a Blueprint change you asked for.

### 6. Verify

Run the smoke checks below. The website's bundle should contain the API's origin, and the API should
answer the website's origin with `Access-Control-Allow-Origin`.

### Afterwards

Nothing happens by itself. The three routes stay distinct:

| You want to | Do this | What deploys |
| --- | --- | --- |
| Ship a **code** change | Push, then press **Manual Deploy** on the service | That service, from the new commit |
| Change **`render.yaml`** | Push, then press **Sync** on the Blueprint | Every resource the change affects, redeployed to apply it |
| Have pushes deploy by themselves | Set `autoDeployTrigger: commit` per service, and re-enable **Auto Sync** | Both routes become automatic — a deliberate decision, not a default to drift into |

Auto Sync and `autoDeployTrigger` are independent. Leaving Auto Sync on while every service says `off`
still lets a push that edits `render.yaml` redeploy the services it affects.

## API service — exact settings

| Setting | Value |
| --- | --- |
| Type | Web Service |
| Runtime | Node |
| Plan | Free |
| Region | Frankfurt (closest to the municipal source and the users) |
| Branch | `main` |
| Root directory | *(repository root)* |
| Build command | `corepack enable && pnpm install --frozen-lockfile && pnpm --filter @abfall-radar/api build` |
| Start command | `pnpm --filter @abfall-radar/api start` |
| Health check path | `/health` |
| Auto-deploy | **Off** |

### Environment variables

| Key | Value | Why |
| --- | --- | --- |
| `NODE_VERSION` | `24` | `package.json` requires `>=24 <25`. |
| `NODE_ENV` | `production` | Turns the API documentation off by default. |
| `SOURCE_STORAGE` | `local` | Preserves on-demand operation. Set this before starting the updated pilot binary. |
| `HOST` | `0.0.0.0` | **Not optional.** The application defaults to `127.0.0.1`, which Render cannot route to. |
| `PORT` | *(leave unset)* | Render injects it; the application reads it. |
| `LOG_LEVEL` | `info` | |
| `API_DOCS_ENABLED` | `false` | Already the production default; stated so the decision is visible. |
| `CORS_ALLOWED_ORIGINS` | the static site's exact origin | Comma-separated if there is ever more than one. **No path, no trailing slash.** A malformed value fails the boot with a named error rather than starting a service the website cannot read. |

### The health check

`/health` reports process liveness only. It touches no provider and fetches no municipal source, so a
probe every few seconds cannot turn into traffic against the operator. That is deliberate and the route
says so in its own description — do not repoint the health check at `/api/v1/...`.

Use `GET /ready` for manual release and incident checks. Keep Render on `/health`.
[Render health checks](https://render.com/docs/health-checks) run every few seconds and
persistent failures can restart instances. Probing a serverless primary on that interval
would also defeat compute suspension. No public probe starts a refresh.

| Result | Operator response |
| --- | --- |
| 200 `local` | Intentional local authority. This does not pass a database cutover. |
| 200 `ready` | Current schema, reader access, healthy heads and a usable calendar sample. Still check target areas and rules. |
| 200 `degraded` | At least one usable official projection. Investigate missing, stale or degraded scopes with `pnpm sources:status --due`. |
| 503 `no_usable_calendar` | Inspect population, validity, release compatibility and expiry before directing traffic here. |
| 503 `schema_or_role` | Check history, migration and reader grants with the administrator. |
| 503 `busy` | Readiness admission exhausted. Stop frequent probes, wait for capacity and recheck. Keep platform health on `/health`. |
| 503 `storage_unavailable` | Check access, authentication, suspension, network, TLS and connection limits. Recheck after recovery. |
| No startup | Inspect mode and required configuration. Never substitute a different authority on failure. |

### Durable release sequence

These are future steps requiring explicit authorization. The blueprint still specifies local
mode. Ensure a future reviewed blueprint sync preserves the intended mode and references
secrets externally. Do not mix local and PostgreSQL readers behind the same origin.

1. Complete independent review. Observe CI including the mandatory private PostgreSQL
   step. Check [supported PostgreSQL majors](https://www.postgresql.org/support/versioning/)
   and the hosted plan, verified TLS, direct sessions and connection limits. Use the
   [roles and migration procedure](source-storage.md#configuration-and-least-privilege).
   Keep the migrator out of both hosted runtime environments.
2. With the new trusted binary apply `pnpm sources:migrate` separately. Use the
   [due preview and first publication](source-refresh.md#local-verification-and-operation)
   in supervised sessions. Resolve blocked declarations. Confirm expected areas, editions,
   checks, household rules, outstanding notices and both sides of the year boundary.
3. Before routing users, verify the [trusted scheduler settings](source-refresh.md#hosted-prerequisites-and-monitoring),
   owner decisions and budget. Only with separate permission set the exact enable variable.
   Check the first **scheduled** run on the protected default branch. Match its run ID and
   trigger type to a started/completed pair. Confirm due checks advanced their timestamps,
   stable publications did not change version and the next due pass succeeds without a visit.
   A dry run or an empty run cannot prove unattended verification. On failure unset the
   variable, let active jobs finish and inspect status before any supervised recheck.
4. Set API-only `SOURCE_STORAGE=postgres` and `SOURCE_READ_DATABASE_URL` in the secret
   environment and deploy the API using the settings above. Check health, readiness, CORS,
   a current schedule, partial coverage and household data, including after a restart.
   Deploy the static site against that exact HTTPS origin using `VITE_API_BASE_URL`.
   Check progressive loading, localized retry and the published horizon.
5. Build the [extension](#the-extension) against the same origin. Verify host permissions,
   retained choices, settings, reminders and duplicate suppression on a disposable upgrade
   profile before any authorized distribution. Keep the extension identity stable.
   Rehearse a v4 user without opening the popup. No calculated alarm is allowed until
   the user explicitly confirms both bins in settings and saves. Check official reminders
   independently. On the site a v1 weekday also needs confirmation of bin availability.
   Follow the [read traffic limits](source-storage.md#read-traffic-and-capacity) and
   [Actions plan checks](source-refresh.md#pilot-requirements).
6. On regression pause scheduling and inspect the last committed heads. Roll back clients
   and then compatible API code as needed. Avoid a client that assumes bin availability
   from the weekday alone. Disable legacy calculations or upgrade the affected client
   before restoring reminders. Earlier builds cannot enforce the profile check. Keep the primary and schema. Older writers
   cannot reverse a declaration. Follow [compensating publication](source-storage.md#migration-cutover-and-recovery)
   for data changes. Monitor expiry throughout. Unsetting the switch does not undo a write.

A pilot can use a separate direct PostgreSQL service. [Render Free](https://render.com/docs/free)
can sleep after 15 idle minutes and its free database expires after 30 days. Evaluate
[Neon limits](https://neon.com/docs/introduction/plans) including compute, storage, transfer
and cold connections before selecting a pilot. Keep a margin for retries, readers and
maintenance. Recheck pricing before activation. Neither free capacity nor exact job timing
is guaranteed.

---

## Static site — exact settings

| Setting | Value |
| --- | --- |
| Type | Static Site |
| Plan | Free |
| Branch | `main` |
| Root directory | *(repository root)* |
| Build command | `corepack enable && pnpm install --frozen-lockfile && pnpm --filter @abfall-radar/web build && pnpm --filter @abfall-radar/web test:build-output` |
| Publish directory | `apps/web/dist` |
| Auto-deploy | **Off** |

### Environment variables

| Key | Value | Why |
| --- | --- | --- |
| `NODE_VERSION` | `24` | |
| `VITE_API_BASE_URL` | the API service's exact origin | Build-time. Vite inlines it, so **changing it needs a rebuild**, and **nothing secret may be set here**. |

Unset, the website falls back to its own origin — which is what local development uses behind the Vite
proxy, and which will not work on a static host where no proxy exists.

Render sets this as a service environment variable, and a variable already in the environment **beats
every env file**, so nothing a contributor keeps in `apps/web/.env*` can change what Render builds.

The emitted-artifact audit resolves the **same** mode, env directory and artifact directory as the build —
the contract in `apps/web/src/config/api-base-url.env.ts`. Both default to production, which is what the
Blueprint commands run; a non-default build pairs with an audit on the same mode, so
`vite build --mode pilot` is audited with `test:build-output --mode pilot`. The
env files work too — `apps/web/.env.production.local` is the convenient way to configure a production
build locally — and the build refuses an invalid value from a file exactly as it refuses one from the
environment. A refusal names the variable and the reason but never the value, so a mistyped URL carrying
credentials does not end up in the deploy log.

### Redirect/rewrite rule

A single-page application: every unmatched path must serve `index.html`, or reloading a deep link
returns Render's own 404 instead of the application.

| Source | Destination | Action |
| --- | --- | --- |
| `/*` | `/index.html` | Rewrite |

---

## Smoke checks

### Can be run now, locally

```bash
# Build and start the API exactly as Render will.
pnpm --filter @abfall-radar/api build
NODE_ENV=production SOURCE_STORAGE=local HOST=0.0.0.0 PORT=3210 \
  CORS_ALLOWED_ORIGINS=http://127.0.0.1:4310 \
  pnpm --filter @abfall-radar/api start

# Build and serve the website against it.
VITE_API_BASE_URL=http://127.0.0.1:3210 pnpm --filter @abfall-radar/web build
python3 -m http.server 4310 --bind 127.0.0.1 --directory apps/web/dist
```

### Need the real public URLs

Run these after step 5 above, replacing the hosts.

```bash
API=https://abfall-radar-api.onrender.com
WEB=https://abfall-radar-web.onrender.com

# 1. Liveness. First call after a sleep may take ~1 minute; that is the free plan, not a fault.
curl -sS "$API/health"

# 2. The catalogue.
curl -sS "$API/api/v1/cities"

# 3. Cross-origin headers for the website, and none for anyone else.
curl -sSi -H "Origin: $WEB" "$API/api/v1/cities" | grep -i access-control
curl -sSi -H "Origin: https://not-us.test" "$API/api/v1/cities" | grep -i access-control   # expect none

# 4. The preflight is answered, not 404.
curl -sSi -X OPTIONS -H "Origin: $WEB" -H "Access-Control-Request-Method: GET" \
  "$API/api/v1/cities" | head -1                                                # expect 204

# 5. Documentation really is off.
curl -s -o /dev/null -w '%{http_code}\n' "$API/docs"                            # expect 404

# 6. Deep-link rewrite.
curl -s -o /dev/null -w '%{http_code}\n' "$WEB/anything/deep"                    # expect 200
```

Then, in a browser on the site:

1. choose Koblenz → a district → confirm; a schedule with source details appears;
2. reload; the district is restored from local storage;
3. switch the bins on with a weekday; calculated rows appear with the “Berechnet” badge and both
   provenance lines;
4. stop the API service from the dashboard, reload the site, confirm the failure surface names the
   problem and offers **Retry**; start the API again and press Retry.

---

## Rollback

Nothing here is destructive, and there is no database to migrate.

- **Website:** Render keeps previous deploys. *Manual Deploy → pick an earlier commit*, or roll back
  from the deploy list. The bundle is self-contained, so the previous build is immediately correct.
- **API:** the same. If a bad `CORS_ALLOWED_ORIGINS` is the problem, fix the variable and redeploy —
  the process refuses to start on a malformed value, so a boot loop with that error in the log is
  telling you exactly what to change.
- **Both:** suspend the service from the dashboard to take the pilot offline without deleting anything.
- Users lose nothing either way: every setting is in their own browser, and the extension keeps working
  against whatever origin it was built for.

**What the free plan limits.** A free *web service* can be rolled back only to its **two most recent
previous deploys**; anything older is no longer an option in the deploy list. Past that point the route
back is *Manual Deploy → pick an earlier commit*, which is a **rebuild**, not a restore: it uses the
service's **current** settings and environment variables, not the ones that were in effect when that
commit was first deployed. So if a configuration change is part of what you are undoing, change it back
in the dashboard as well — redeploying the old commit alone will not.

---

## The free plan, honestly

Two separate facts, from two separate sources. Keeping them apart matters, because only one of them was
measured here.

**Render's documented behaviour.** A free web service spins down after a period of inactivity, and a
request that arrives while it is down takes roughly a minute to be served while the service starts
again. That is Render's published description of its free instances; **no real Render service was
deployed or timed for this document.**

**What this repository measured.** `DEFAULT_TIMEOUT_MS` in `@abfall-radar/api-client` is **8 seconds**.
Against a **locally simulated stall** — an HTTP proxy that delays every response, standing in for a
service that is starting — the built website behaved like this:

| What happens | Observed locally, against a simulated stall |
| --- | --- |
| First load while the API does not answer | Error surface after **8.5 s**: “Die Abfuhrtermine konnten nicht geladen werden. Die Anfrage hat zu lange gedauert.” |
| Is a **Retry** offered? | Yes |
| Retry once the API answers again | Recovers completely; the schedule then loads |

This is a client-behaviour simulation. It shows what an 8-second deadline does when a response is late.
It does **not** measure Render's proxy, TLS, routing or wake path, and it should not be read as though
it did.

Put together: if Render's documented spin-up is around a minute and the client's deadline is 8 seconds,
the first request after a spin-down is expected to fail rather than wait. That expectation needs
confirming against a real service at first deployment.

### Is the free pilot usable?

**For the website, yes — with a caveat worth telling people.** A visitor arriving at a spun-down service
sees a clear, correct error naming a timeout, and a Retry button. Retrying over the following minute
gets them through, and everything afterwards is fast because the service stays awake while it is being
used. It is a poor first impression, not a broken product, and nothing invents or substitutes data
while it waits.

### Reminders: three different paths, three different answers

“Reminders fail on a sleeping API” is too broad. `showReminder` can reach a notification three ways, and
they do not depend on the API equally.

**Official schedules.** A covering positive local-mode cache can answer directly.
A durable publication prompts revalidation even on a hit so corrections can stop
delivery. On failure only independently usable cached evidence can contribute.
A successful withdrawal or cancellation remains binding.

**Household schedules.** Eligible households require current rules. A failed
verification cannot create calculated reminders. An independently confirmed
official collection can still be announced after recovery is exhausted.

**Transient recovery.** The worker retries the full decision once on temporary
API capacity or storage errors, gateway failures and transport loss on a source
read. It keeps the 8-second request budget. A short wait respects a valid
`Retry-After` up to two seconds with a 250 ms minimum and 0–150 ms jitter.
Longer instructions rule out that short retry. No polling. Catalogue-only
offline failures, rejected evidence and expiry do not trigger recovery.
A best-effort one-shot alarm at 30 seconds covers losing the worker during its
timer. Discard a recovery ticket older than 60 seconds. The alarm grants no
eligibility. Recheck settings, day, withdrawal, cached authority and notification
history on re-entry. Successful submission consumes that morning. Delivery and
durable recording remain separate operations across a crash.

An always-on API is required for dependable reminders. A short retry cannot
reliably cover a cold start, device sleep, a closed browser or revoked permission.

### What is deliberately *not* done about it

- **No keep-alive pinger.** A cron job hitting `/health` on a schedule to keep a free service awake is a
  way of not paying for a paid service, and it spends the free plan's monthly hours doing it.
- **No longer timeout.** Raising the client's 8 seconds to 60 would make every genuine outage take a
  minute to report, on every surface, to make one deployment choice look better.
- **No cached or estimated stand-in.** Showing yesterday's answer as today's is the one thing this
  product refuses everywhere else.

### If reminders need to be dependable

Move the **API** to a paid instance that does not spin down. The static site can stay free — it is served
from a CDN. Nothing in the configuration changes except the API's plan. That removes spin-down as a
cause; it does not make delivery guaranteed.

---

## The extension

The extension is **not** deployed by this blueprint. It is built separately and loaded as an unpacked
extension or packaged for a store.

A production build has to be told which API to talk to, and the release guard will not let it default:

```bash
WXT_RELEASE=1 WXT_API_BASE_URL=https://abfall-radar-api.onrender.com \
  pnpm --filter @abfall-radar/extension zip
```

`WXT_RELEASE` turns on `assertReleasableApiBaseUrl`, which refuses a missing origin, a loopback origin
and anything that is not HTTPS — so a release artifact cannot quietly ship pointed at `127.0.0.1`. The
host permission in the manifest is derived from that same value, so the permission the extension asks
for and the origin it contacts cannot disagree.

Its requests come from the service worker under a granted host permission, so they are **not** subject
to the browser's cross-origin rules and need no entry in `CORS_ALLOWED_ORIGINS`. Adding the API's origin
there would make no difference to the extension either way.

**The locally installed development extension is separate and unaffected.** It was built for
`http://127.0.0.1:3000` and keeps talking to a local API. Updating it is
`pnpm --filter @abfall-radar/extension install:local`; see `apps/extension/README.md`. Do not point that
workflow at a production origin by accident — the destination and the API origin are independent
settings.

---

## Verification already performed

All of this was exercised locally, against the real production artifacts, before the blueprint was
written:

- the API's esbuild bundle built and started with `NODE_ENV=production HOST=0.0.0.0`, bound to every
  interface, and answered `/health`, `/api/v1/cities`, `/api/v1/providers/.../service-areas` (34 areas)
  and `/api/v1/providers/.../household-rules` (32 replacements, live source check `verified`);
- documentation returned 404 under `NODE_ENV=production`;
- `SIGTERM` produced a clean `Shutting down` and exit — the signal Render sends;
- the artifact was deleted, rebuilt and restarted, and served every route from a cold, empty
  filesystem; the API contains no runtime filesystem writes at all;
- the website was built with `VITE_API_BASE_URL`, emitting exactly four audited files
  (`index.html`, one JS, one CSS, one hashed SVG) with `publicDir: false` intact;
- the built site, served from a **different origin**, loaded a schedule, calculated household
  collections with both provenance lines, and restored its selection across a reload, with no console
  errors and every API call going to the configured origin;
- the cross-origin headers were checked against the running process for a listed origin, an unlisted
  origin, and a preflight;
- the cold-start table above was measured against a **locally simulated stall**, not against Render;
- the Blueprint validates against Render's **official published JSON schema**;
- the deployment build matrix in `pnpm verify:deployment-build` ran: unset, two distinct origins, a
  malformed value that fails before emitting, cross-checks proving the audit exemption is exact, and
  the clean-direct-build publication boundary — 13/13.

**Not verified, and cannot be until the services exist:** the real Render URLs, Render's actual
spin-down and spin-up timings, the static host's rewrite rule, Blueprint creation and Sync behaviour,
Render's build environment resolving the pnpm workspace, and TLS.
