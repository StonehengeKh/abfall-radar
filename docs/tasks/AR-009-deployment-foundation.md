# AR-009: Deployment foundation for the website and API

- Status: **Implemented.** Independent final review **APPROVE** on 2026-12-17, with **all seven findings
  closed**. The deployment preparation is verified **locally**: configuration resolution, build-time
  refusal, the emitted-artifact audit, the CORS policy and the deployment verification matrix all pass
  against real production builds. **The live Render deployment remains unverified** — no service has been
  provisioned, nothing is deployed or published, no billing is enabled, no credential was created or
  changed, and the Blueprint's two placeholder URLs are still placeholders. Activation is the manual
  sequence in `docs/deployment/render-runbook.md`.
- Review history: 2026-10-01 closure review **APPROVE** on the snapshot it read; 2026-12-17 final
  pre-commit review **REQUEST_CHANGES** (2 major, 4 minor); 2026-12-17 closure review
  **REQUEST_CHANGES**, closing three and reopening four; 2026-12-17 closure review round two
  **REQUEST_CHANGES**, closing raw URL validation, executable-HTML origin restrictions, `Vary`
  preservation and credential redaction; 2026-12-17 closure review round three **REQUEST_CHANGES**,
  closing filesystem isolation and explicit artifact mode and leaving two defects inside the behavioural
  harness — a synchronous `XMLHttpRequest` reaching the network from a jsdom worker, and the socket hook
  surviving a setup failure; 2026-12-17 closure review round four **REQUEST_CHANGES**, closing socket
  restoration and leaving one defect — jsdom executing the emitted HTML's own inline scripts during
  document construction, before the guards were installed; 2026-12-17 closure review round five
  **APPROVE**, closing that defect and the task.
- Owner: Claude Code (implementer), Codex (reviewer)
- Branch: `feat/deployment-foundation`, from `main` at `56d88c5` (contains AR-008)

## Goal

Make the website and the API deployable to Render on a free pilot, without changing what the product
says about its data. The preparation is configuration, a documented runbook, and the two small code
changes a separate-origin deployment actually requires — not a platform abstraction.

## Context

- Everything so far has run on one machine: the website reaches the API through a Vite dev proxy on its
  own origin, and the extension is built for `http://127.0.0.1:3000`.
- Two things break the moment the API is a separate service: the website has no way to name it, and the
  API sends no cross-origin headers.
- The API already had what a platform needs — graceful `SIGINT`/`SIGTERM` shutdown, `HOST`/`PORT` from
  the environment, and a `/health` route that deliberately touches no provider. None of that was added
  here.

## Scope

### The two code changes a separate origin requires

- **`VITE_API_BASE_URL`** (`apps/web/src/config/api-base-url.ts`, `apps/web/src/config/api-base-url.env.ts`,
  `apps/web/vite.config.ts`). Unset, the website uses its own origin exactly as before. Set, a Vite plugin
  **fails the build before emitting anything** if the value is not a usable origin, naming the variable
  and the reason — **never the value**, so a mistyped URL carrying credentials cannot reach a build log —
  judged on the **raw** value, so syntax the `URL` parser would normalize away (surrounding whitespace,
  `/path/..`, a bare `?` or `#`) is refused rather than silently discarded.
- The value is resolved through Vite's own `loadEnv`, **once**, and handed to the validator, the bundle
  definition and the emitted-artifact audit alike. Reading `process.env` alone meant a value supplied the
  ordinary Vite way — `apps/web/.env.production.local` — was invisible: the build emitted a same-origin
  bundle, exited 0, and never refused an invalid value in that file. `loadEnv` matches by prefix, so the
  helper then selects the **exact** key; no other variable is read or defined.
- One **resolution contract** (`apps/web/src/config/api-base-url.env.ts`) states the mode and the env
  directory, and both `vite.config.ts` and `vitest.build-output.config.ts` read it in their *configuration*
  functions — before Vitest can load `.env.test` into the process environment, where a resolver cannot tell
  it from a genuine external override. The mode comes from an **explicit** `--mode` on either command line
  and from nothing else, so `--mode X` pairs with `--mode X` for every X, including `test`; absent a flag
  both sides use production. No mode name is reserved and the runner's own mode is never read.
- The contract names **no build output directory**. One used to be resolved from the environment and
  forced `emptyOutDir`, so any value of that variable could empty an arbitrary directory — through a
  symlink included — on an ordinary build. The deployment verifier passes `--outDir` on the command line
  for a directory it created itself; the audit reads `ABFALL_RADAR_ARTIFACT_DIR`, which nothing writes to.
- The raw check also refuses **backslash** path syntax. For http(s) the `URL` parser treats a backslash as
  a path separator and removes the path, so `https://host\path\..` normalized to a bare origin and passed
  every parsed-component check in all three validators.
- The build **defines the normalized origin** rather than letting Vite inline the raw spelling, so
  equivalent spellings of one origin produce byte-identical bundles carrying only the normalized value.
- The emitted-artifact audit sanctions exactly that origin — by string equality, never a prefix, domain
  or substring — and obtains its expectation through the **shared `parseApiBaseUrl`**, not through the
  build's own copy of the rules, so the check is independent of the thing it checks. The exemption covers
  **emitted JavaScript assets only**: `scanHtml` drops it before scanning any inline script, `on*` handler
  or nested `srcdoc`, which the emitted shell has no need of and which is where injected executable
  content would otherwise have been sanctioned.
- The audit also establishes that the shipped application **works**. It validates the artifact first — the
  structural checks and the protected-asset scan, applied by this check rather than assumed to have run in
  another test — and only then parses the emitted `index.html`, with its own shell and mount node,
  **inert**: `runScripts: 'outside-only'`, so nothing the artifact contains runs by itself. The guards go
  in next, and the only code that ever executes is the one entry asset it has already checked, evaluated
  explicitly. Parsing with `runScripts: 'dangerously'` ran inline scripts synchronously during
  construction, before any guard existed, so an inline synchronous `XMLHttpRequest` in emitted HTML reached
  a real listener while the static scan — a separate test — was correctly rejecting that same HTML. Every
  request —
  subresource, `fetch` or `XMLHttpRequest` — is answered by one interceptor from the artifact or refused,
  with any socket connection raised and asserted absent. `XMLHttpRequest` is refused outright, because
  jsdom reconstructs a *synchronous* one inside a worker thread that neither the interceptor nor the
  socket patch reaches, and the application needs none — it transports everything through `fetch`. It
  requires the startup operation
  `GET /api/v1/cities` on the configured origin, exactly that and nothing else, and requires the city in
  the controlled response to appear in what the application rendered. Three weaker versions preceded it:
  checking only for unsanctioned origins passed an unconfigured bundle audited as configured; a substring
  search accepted a React diagnostic URL, an unrelated literal and an orphan asset; and a `fetch` observed
  in a *synthetic* document accepted both a renamed mount node and an entry replaced by a bare `fetch`,
  while jsdom's own XHR still reached the network.
- The runtime tells the two configuration failures apart: a page with no trustworthy origin and a
  deployment whose API URL is unusable are different problems and no longer share one message.
- **`CORS_ALLOWED_ORIGINS`** (`apps/api/src/http/cors.ts`). A closed list of exact origins, GET/HEAD
  only, no credentials, no wildcard, and `Origin` **merged into** whatever `Vary` already says rather
  than replacing it — merged `onSend`, when the headers are final, so a dimension set by the route
  handler itself survives as well as one set by an earlier hook. Each entry is judged on its raw bytes
  after the list separator's whitespace is removed, so an entry that the `URL` parser would normalize
  back to a bare origin is refused instead of being broadened to the whole origin; the refusal names the
  entry's position and reason, never the entry. Written as a small hook rather than adding a
  plugin dependency: the policy is short enough to state in full, and a plugin's configuration surface
  (wildcards, credential echoing, regex origins) would all have to be deliberately switched off.

### Verification

- `scripts/verify-deployment-build.mjs` runs every configuration case as a **real** production build plus
  the real audit. Each invocation owns a private temporary workspace; each case owns a private env
  directory and a fresh output directory named on the build's own command line. It never reads, writes or
  enumerates anything in `apps/web` — a developer may keep their own env files there, dangling symlinks
  included — and it releases only its own directory, on exit and on `SIGINT`/`SIGTERM`. Two earlier
  designs failed here: the first wrote fixtures into `apps/web` and built into `apps/web/dist`; the second
  kept a fingerprint of the developer's env files to prove it had not, which read every `apps/web/.env*`
  path and so aborted the whole matrix on an unrelated dangling symlink. Developer-file integrity is now
  asserted from outside, by sentinel probes, which is where an external check belongs.

### Configuration and documentation

- `render.yaml` — both services, `autoDeployTrigger: "off"`, health check on `/health`, SPA rewrite, and
  clearly marked placeholder URLs. The API keeps `plan: free`; the static site declares **no** `plan`,
  because Render's schema does not accept one there. Validated against Render's official published JSON
  schema.
- `scripts/verify-deployment-build.mjs` (`pnpm verify:deployment-build`) — runs the deployed build
  command across every configuration case and asserts the artifact audit's exemption is exact.
- `docs/deployment/render-runbook.md` — dashboard settings, environment variables, deployment order,
  smoke checks split into *runnable now* and *needs real URLs*, rollback, the free-tier assessment, and
  the extension's production build.

## Non-goals

- **No database.** Nothing persists server-side; adding one would be inventing a requirement.
- **No keep-alive pinger, no cron, no worker.** See the free-tier section of the runbook for why the
  sleep is reported rather than worked around.
- No change to the client timeout, to retry behaviour, or to any reminder guarantee.
- No provisioning, no billing, no publication, no credential changes.

## Acceptance criteria

- [x] The API binds the interface and port the platform requires, and `HOST=0.0.0.0` is documented as
      not optional because the application's default would be unreachable.
- [x] Graceful shutdown on the signal the platform sends — verified by sending `SIGTERM` to the
      production artifact.
- [x] The health check reports liveness without fetching any municipal source.
- [x] Provider data survives the production bundle: 32 holiday replacements and a live source check
      returning `verified`, served from the esbuild artifact.
- [x] A restart on an empty filesystem serves every route; the API performs no runtime filesystem
      writes.
- [x] The website's API origin is configured through build-time configuration validated by the existing
      shared contract, defaulting to the previous same-origin behaviour.
- [x] Cross-origin access is granted to exactly the configured origin, and extension worker access is
      unaffected — CORS governs what a browser page may read, never what the server serves.
- [x] The extension's production build is documented with `WXT_API_BASE_URL` and the existing
      `WXT_RELEASE` guard; the locally installed development extension is untouched.
- [x] Placeholders are clearly marked until Render assigns real URLs.
- [x] The free-tier limitation is measured, and the reminder guarantee it cannot provide is named.

## Preserved contracts

- [x] Official-source validation, calculated-event labels, household-rule verification and the
      2026-12-26 coverage boundary are unchanged — no file under `packages/data-providers`,
      `packages/domain` or `packages/schedule-format` was touched.
- [x] The website's audited-asset pipeline and `publicDir: false` are unchanged; the production build
      still emits exactly four audited files and the same CSS artifact name as before.
- [x] No secret enters a frontend bundle or version control. The only build-time variable is a public
      API origin, and the runbook says so where someone might be tempted to add one.

## Verification

```bash
pnpm check
pnpm --filter @abfall-radar/api build && pnpm --filter @abfall-radar/api start   # with HOST/PORT set
VITE_API_BASE_URL=… pnpm --filter @abfall-radar/web build
```

Local verification performed against the real production artifacts is listed in the runbook under
*Verification already performed*, together with what cannot be verified until the services exist.

## Risks and decisions

- **The free API sleeps and the clients time out at 8 s**, so the first request after a sleep fails
  rather than waiting. The website recovers via its existing Retry; the extension's reminder cannot,
  because no person is present. Recorded as a product limitation of the free pilot, not worked around.
- CORS is hand-written rather than delegated to `@fastify/cors`. That avoids a dependency and a lockfile
  change for roughly forty lines of policy, at the cost of owning it — so it is covered by twenty tests
  including the negative cases.
- `render.yaml`'s static-site rewrite and Render's own resolution of the pnpm workspace are declared
  from the platform's documented behaviour and **not** verified here; they are listed as unverified.
