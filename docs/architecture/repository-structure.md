# Repository architecture

## Goals

- Keep deployable products independently buildable.
- Share stable domain, provider, API, and visual contracts without copying.
- Allow a municipal source to be added without changing product behavior.
- Preserve a clear path from local-only extension behavior to a normalized backend.

## System context

```mermaid
flowchart TD
  Sources["Municipal and community sources"] --> Providers["Provider adapters"]
  Providers --> Domain["Validated domain models"]
  Domain --> Extension["Browser extension"]
  Domain --> Web["Responsive web app"]
  Domain --> API["Node.js API"]
  API --> Client["Typed API client"]
  Client --> Extension
  Client --> Web
  Client --> Mobile["Mobile app"]
```

The extension now reads the API exclusively through `api-client`; it no longer resolves a provider
locally. The normalized domain model remains the boundary that product surfaces consume, and the
transport-to-domain mapping is one explicit adapter inside the consumer.

## The api-client boundary

`packages/api-client` is browser-safe and transport-only, per
[ADR 0004](../decisions/0004-extension-api-integration.md). Two rules shape it beyond the ownership table
above.

**It does not depend on `packages/domain`.** This package owns the wire shape and the domain owns the
business model; neither is expressed in terms of the other. Mapping between them belongs to whichever
consumer needs it, and stays there unless [the extraction rule](#when-a-mapping-becomes-shared) is
satisfied.

**A transport operation is not a product phase.** `packages/api-client` reports the real endpoint
operation that failed; the application request owner records why that call was running and owns the
resulting Retry transition. Product code must not rewrite the transport operation or infer Retry from
it, a retained selection, or an identifier alone. This keeps failure translation in `api-client` and
application state, attempt ownership, and retry policy in the consuming app.

**Its types are generated and its validators are hand-written.** OpenAPI stays the canonical contract, so
`src/generated/` is emitted from the document and never edited. Runtime validators are hand-written and
scoped to the untrusted HTTP boundary, because generated types vanish at runtime. A compile-time check
pins each validator to its generated type, and a drift test in `apps/api` fails when either committed
artifact is stale.

Generation is owned by `apps/api`, which owns the contract: its script builds the application in process
and writes both artifacts, including the one inside `packages/api-client`. That dev-time coupling points
from an application to a package, which the dependency direction allows. The inverse — tooling inside a
shared package reaching into an application's layout — is the direction the architecture forbids.

## The extension network boundary

`apps/extension` constructs an HTTP request in exactly one place: the Manifest V3 background service
worker. A popup is a short-lived window, so letting each UI surface issue its own requests would scatter
the timeout, cache, and error policy across components that are destroyed when it closes.

Every other surface reaches data through a typed message contract that is validated at runtime on both
sides, because a message crosses a process boundary even though both sides ship in one artifact. The
boundary is enforced mechanically: a test walks the popup entry's import graph and fails if `api-client`
is reachable from it.

Message-envelope and persisted-storage schemas are **strict**, while API response validators **strip**
unknown members. The difference is deliberate: an unexpected member on an internal boundary is a defect,
whereas an additive server field must not break an installed extension.

## Workspace ownership

| Workspace | Owns | Must not own |
| --- | --- | --- |
| `apps/extension` | Browser lifecycle, permissions, storage, alarms, popup composition, the worker-owned network boundary | Municipal parsing, reusable domain rules, or HTTP outside the background worker |
| `apps/web` | Web shell and feature composition, application state, the request lifecycle, and one named web data boundary that owns every HTTP call | Browser extension APIs, municipal parsing, HTTP outside its data boundary |
| `apps/api` | HTTP composition, persistence, jobs, provider orchestration | Product UI |
| `apps/mobile` | Native shell and native feature composition | DOM components |
| `packages/domain` | Schemas, models, pure business rules | Frameworks, I/O, municipality details |
| `packages/data-providers` | Source contracts, adapters, normalization | Product UI or persisted user settings |
| `packages/schedule-format` | Framework-free schedule presentation rules: source-local day, event order, featured event, collection day, drop-off window, date formatting, shared copy ([ADR 0006](../decisions/0006-schedule-format-package.md)) | React, the DOM, storage, I/O, application-specific copy |
| `packages/ui` | Semantic tokens, DOM React primitives, and the shared schedule components and menus | Product-specific data fetching, controllers, navigation, storage |
| `packages/api-client` | Typed transport contract, request construction, deadlines, failure translation | Application state, visual behavior, a cache, a product retry policy, or a domain dependency |
| `packages/test-utils` | Cross-workspace builders and adapters | Product-only fixtures |

## Dependency direction

```mermaid
flowchart LR
  Apps["apps/*"] --> UI["ui"]
  Apps --> Client["api-client"]
  Apps --> Providers["data-providers"]
  Apps --> Domain["domain"]
  UI --> Domain
  Providers --> Domain
```

Dependencies only point toward stable shared capabilities. Shared packages never import from
`apps/*`, and domain never imports another product package.

**`api-client` has no edge to `domain`, deliberately.** An application depends on both independently
and owns the mapping between them, per [ADR 0004](../decisions/0004-extension-api-integration.md) and
[the api-client boundary](#the-api-client-boundary) above. A diagram edge from the client to the
domain would contradict both.

**Rules every boundary must apply live in `domain`, and each boundary applies them itself.** Which way a
category may be collected (`collection-policy.ts`: the trusted policy, the per-event appointment check,
identity collapse and declared-coverage check) and how two timestamps compare (`timestamp.ts`) are
domain rules, because the API route, the extension's stored payload and reminder, and the web's
response invariants must agree on them exactly ([ADR 0008](../decisions/0008-source-editions-and-refresh.md),
I8). The api-client does not apply them: it stays a structural transport without a domain edge, and
its consumers run the domain rule at their own boundary. `@abfall-radar/domain/timestamp` is a second
export of the domain package, free of imports, so `schedule-format`'s timestamp and source-day modules
reach the comparator without loading zod and every schema.

## When a mapping becomes shared

This section **explains and applies** the mandatory rule in
[`docs/ai/shared-rules.md`](../ai/shared-rules.md); it does not replace it. The shared rules govern the
repository, and nothing here — including anything labelled canonical — overrides them. The mandatory
wording is:

> Create a new shared abstraction after a real second consumer exists or when a stable domain
> boundary already requires it.

What this section supersedes is narrower: the earlier "**until** a second consumer exists"
formulations that read the first route as the only one.

**The arrival of another consumer — second, third, or any later — triggers only an explicit
comparison and review. Consumer count never mandates extraction.** Counting is a prompt to look, not
a verdict, and no number is a threshold. Extracting on the count alone produces packages that exist
because arithmetic said so, and they accumulate whatever the next consumer also half-needs.

**A new shared package must not be created merely because mobile, or any other consumer, now
exists.**

### The two permitted grounds

Extraction is allowed on **either** ground. They are alternatives, not a conjunction, and the second
one does **not** require a second consumer or any concrete duplication.

**Ground A — demonstrated duplicated behavior that justifies a shared abstraction.** Requires all of:

- **proven identical semantics** — not merely a similar shape. Trivial structural similarity is
  insufficient, and similar-looking code alone never proves the behavior belongs in one abstraction;
- **a stable owner** — one workspace whose responsibility the extracted thing genuinely is;
- **an appropriate dependency direction** — the shared package must not make `api-client` depend on
  `domain`, and no shared package may depend on `apps/*`;
- **a meaningful reduction in duplicated policy** — a decision that two consumers must not answer
  differently, rather than a body of code whose correctness something shared already pins.

**Ground B — a stable domain boundary that already requires the abstraction**, even before a second
consumer exists. This ground stands on the responsibility that exists **now**, so it requires:

- an explanation of the **present domain responsibility** the abstraction carries, and why that
  boundary already needs it to be one thing rather than a detail of one consumer;
- the same **ownership and dependency-direction** constraints as Ground A.

It does **not** require concrete duplication, a second consumer, or evidence about a hypothetical
future one — asking for that evidence is what turns this ground into a dead letter.

**Speculative future reuse is not a stable domain boundary.** "Mobile will probably need this" names
a consumer that does not exist; it says nothing about a responsibility that does. The test is whether
the boundary is already real in the domain, not whether someone might later stand on the other side
of it.

**Consumer-local adapters stay valid when consumers differ in lifecycle, failure handling,
persistence, or presentation boundaries.** Two adapters that translate between the same two
vocabularies but sit on boundaries with different rules are not duplication worth removing; forcing
them together replaces a readable repetition with a parameterized abstraction that serves neither
side well.

The review point for **Ground A** is phrased once, and this is the wording:

> **Re-evaluate extraction when another concrete consumer exposes proven identical behavior and a
> stable owner.**

Not on a count, not on a schedule, and not because a particular workspace has appeared. **Ground B
needs no such trigger**: a stable domain boundary can be recognized at any time, on the strength of
the responsibility it already carries.

[ADR 0005](../decisions/0005-responsive-web-schedule.md) applies this rule and records why the browser
extension and the web consumer each keep a consumer-local transport-to-domain adapter for that
milestone. **A future mobile task evaluates this rule from evidence; it is not itself an extraction
trigger.**

## Feature structure

Applications use feature-oriented folders inside their source root:

```text
src/
  app/          Composition, providers, routing
  features/     User outcomes and feature-specific UI
  components/   Application-only reusable presentation
  adapters/     Application runtime boundaries
  storage/      Application persistence
  test/         Application test setup
```

Do not create empty architectural layers. Add a folder when the first owned file exists.

In `apps/extension`, worker state that outlives one call but not the worker — the cache's fenced
decisions, submitted mornings, withdrawal epochs — lives in `src/storage/` beside the persistence it
shadows, and each holder registers how to drop it with `src/storage/worker-memory.ts`, which the test
setup uses to stand in for a restarted worker. `src/test/worker-world.ts` holds the shared world for
worker-level tests: a scripted API, stored records and notification capture.

### Calendar authority and browsing

The provider's Node entry point owns municipal identity, admission, accepted revisions,
cancellation and movement across files. The API returns a projection and a version of that
area's accepted calendars. In local mode snapshot membership belongs to one reader lifetime.
In PostgreSQL mode the API restores that state from one committed area observation and
publication. The vector orders observations and the separate full checks bound offline use.
`meta.basis` describes one day's dependencies at one instant. Optional source revisions
link corrections across readers without exposing municipal UIDs. The browser-safe
`source-revisions.ts` in `@abfall-radar/schedule-format` computes shared vetoes.
It cannot grant coverage. Browser workspaces have no access to the ledger or parser.

The extension gateway validates and admits answers. In `apps/extension/src/storage/` the
responsibilities are divided as follows.

- `cache-key.ts` isolates an origin, provider and service area. `schedule-knowledge.ts` orders
  snapshots, preserves disputes and projects only supported dates. It also reads older
  edition and basis evidence. Only a previously read destination can use a neighbouring
  spillover to repair a cached date during an outage. It performs no I/O.
- `schedule-cache.ts` serializes restore, admission, withdrawal and notification reads.
  The record (`schedule-cache:<key>`) normally holds the entire decision. The guard
  (`schedule-tombstones:<key>`, defined by `schedule-tombstone.ts`) protects a refused
  write or a withdrawal. The same lineage check governs restore and recovery.
  The worker keeps one transient expanded view for contradiction checks. Reminders use
  the ordinary retained window and never depend on an open popup.
- `withdrawal-epoch.ts` fences submission across awaits. `reminder-state.ts` bounds the
  list of announced mornings. `src/test/schedule-store.ts` seeds and inspects stored data.

The web controller and popup hook own the selected area and the current request.
`@abfall-radar/schedule-format` owns the shared coverage rules and copy. The shared
`CalendarMore` control in `@abfall-radar/ui` requests an end date and announces progress.
It knows no provider, URL, edition or storage key. Both surfaces request a covering
schedule and recalculate local household dates within confirmed periods.
The domain owns local household answers and two-bin eligibility. The shared calculator
enforces it. The shared UI renders the unselected question. Each application owns
location binding, storage migration and consent changes. The worker rechecks persisted
answers at submission. User answers never enter the API or publication history.
See [ADR 0008](../decisions/0008-source-editions-and-refresh.md#phase-3-revision-8).

## API composition

`apps/api` is the shared HTTP boundary described in
[ADR 0002](../decisions/0002-shared-http-api.md). Its internal structure follows these rules.

**The application factory is separate from the process entrypoint.** `buildApp` returns a configured
instance without binding a port, registering a signal handler, or calling `ready()`. Tests exercise
the real application through Fastify injection. `server.ts` owns configuration loading, listening, and
graceful shutdown.

**Durable sources.** `apps/api/src/sources` owns the PostgreSQL driver, configuration, validation of
stored publications, observations and reviewed declarations, planning, locking and projection.
`registration.ts` binds the municipal adapter, verification function, catalogue and release serials.
`calendar-release.ts` compares active and registered editions before exposing files or validators.
`scripts/sources.ts` owns sequential, per-scope operations. `migrations/` contains ordered SQL.
`scripts/test-postgres.ts` creates an isolated integration environment with no ordinary test
dependency on a running database. CI also requires `pnpm sources:test`. Browser packages consume the optional publication metadata
through the HTTP contract. They cannot import SQL, the driver, server secrets or raw calendars.
See the [source storage runbook](../deployment/source-storage.md).

**Scheduled operations.** `packages/data-providers/src/node/koblenz/discovery.ts` owns the
official index layouts, identity checks and constrained child locations. In the API workspace,
`policy.ts` computes civil deadlines, `agenda.ts` projects per-scope evidence and selects
targets, `transport.ts` bounds requests, `discovery.ts` records index observations and
`runner.ts` coordinates a single sweep. `.github/workflows/source-refresh.yml` runs the
existing CLI without migrating. Application reads never start a sweep. The provider owns
archive navigation and notice matching in `koblenz/press.ts`. Its `press-history.ts`
records the owner's decisions and the separate legacy index membership. Shared municipal
markup checks live in `koblenz/publication.ts`. The provider binds listing identities. The scheduler
distinguishes successful advisory findings from blocked evidence and technical failures.
`sources/readiness.ts` checks indexed PostgreSQL heads and a real calendar projection at
`/ready`. API-only `sources/read-budget.ts` groups pending scopes before SQL dispatch,
limits each slice to six full publications and allows conditional checks alongside them.
`sources/store.ts` confirms immutable evidence or returns current metadata for the
same publication. The reader rechecks each caller's coverage and freshness.
The client validates retry hints. Extension `background/reminder-recovery.ts` bounds
transient recovery and the lifetime of a fallback alarm. Submission remains in `reminder.ts`. Workers use the direct transactional path. The private maintenance CLI in `scripts/maintain.ts` is the only operational deletion
path. It requires the migration role to apply an explicit bounded batch. See the
[refresh runbook](../deployment/source-refresh.md).

**Cross-cutting concerns are composition functions, not encapsulated plugins.** The validator and
serializer compilers, the error boundary, and the request-identifier hook are installed on the root
instance before any route, so no plugin needs an encapsulation escape hatch. Route modules stay
ordinary Fastify plugins. `@fastify/swagger` is registered before the routes because it collects
schemas through the `onRoute` hook.

**Route schemas are the contract.** OpenAPI is generated from the runtime schemas and is never
maintained by hand. Response schemas strip undocumented fields, so a field cannot be serialized
without appearing in the contract. Documentation endpoints are toggled by configuration rather than by
route code.

Expected failures cross the boundary as RFC 9457 Problem Details from one centralized error handler.
Unexpected failures are logged in full with their request identifier and returned sanitized.

The API uses `service area` as the location-neutral transport term for the domain `District` model.
Transport naming and domain naming are allowed to differ; changing the domain model is a separate
contract-change task.

The production artifact bundles workspace packages, because shared packages publish TypeScript
sources rather than build output, and keeps only the third-party runtime packages the application
itself declares external. The build fails if any other package remains external.

## Data provider contract

Every adapter returns normalized validated data and source metadata. Provider-specific DTOs and
parsers stay inside the provider adapter. A product surface consumes normalized domain models only.

Provider failures are explicit. Fallback or cached data carries a freshness state and is never
silently presented as current official data.

`packages/data-providers` has two entry points, because the browser extension resolves its root while
official ingestion needs Node built-ins, a calendar parser, and an HTML parser:

| Entry | Contains |
| --- | --- |
| `@abfall-radar/data-providers` | Provider contracts, the demo provider, and source metadata types. Browser-safe. |
| `@abfall-radar/data-providers/node` | Retrieval, parsing, hashing, caching, and official municipal adapters. |

The root barrel never re-exports anything under `src/node/`, and a test asserts that by walking the
root export's import graph — both that the root reaches only browser-safe packages, and that
`node-ical`, `node:crypto` and `parse5` really are reachable behind the `./node` subpath, so the first
assertion cannot pass vacuously. A new municipal adapter belongs under the `./node` subpath in its own
folder, holding that municipality's names, URLs, and mappings; the retrieval, caching, identity, and
normalization modules stay manifest-driven and location-neutral.

`src/node/html/` reads an HTML document with `parse5` and knows nothing about any municipality, year or
kind of waste: element visibility, and the lines a reader is shown, in document order — the words of
each line as a browser shows them, the block and ancestors it sits in, and the typed references
(hyperlinks and embedded documents) shown on it, each with its complete label and its target resolved
against the document's base URL. It has no notion of a claim or a publication; which year's section a
line belongs to, which publications the page opens and where each ends, which content is archive, what a
person approved, and what the approval does not account for is the municipal adapter's own concern — for Koblenz, `koblenz/household-publications.ts`, attested against the approved
publication and the other pinned evidence in `koblenz/household-verification.ts`. An adapter asks these
questions and supplies its own approvals and boundaries; it does not re-implement them, and this is not
a general provider framework ([ADR 0008](../decisions/0008-source-editions-and-refresh.md)).

Official calendars are read per **edition** (`CollectionSourceManifest.editionId`, one published file each)
and grouped by service area (`ServiceAreaSource`). `src/node/official-schedule.ts` reads only the editions that
could speak about a range, and the editions deciding an entry that touches it, with bounded concurrency;
`src/node/source-ledger.ts` owns each area's accepted state — the leading statements of every entry across
its editions, and the only rules by which a retrieval may change them; and `src/node/edition-reconciliation.ts`
resolves that state, with each edition's current retrieval, into one answer with a per-day coverage partition
and each day's basis — the editions it depends on (`meta.basis`).
All three are municipality-independent; `src/test/edition-world.ts` is the shared test harness that drives
them through scripted retrievals and a controlled clock. A municipal adapter only
declares its areas and editions (`koblenz/manifest.ts`). The rule that turns those periods into the one
window a client presents is shared by both applications in `packages/schedule-format/src/coverage.ts`.

Retrieval reads an exact allowlisted URL from a server-owned manifest. No request parameter, header, or
body may reach it, so the server-controlled catalogue remains the whole security model rather than one
layer of it.

`apps/api` orchestrates: it resolves a provider and a service area, filters the requested range, maps
domain names onto transport names, and translates failures into Problem Details. It does not parse a
calendar format and does not know a municipal host.

An adapter's external dependencies — `fetch` and a clock — are injected with the real implementations as
defaults, so failure, staleness, and expiry are testable without a network, a wait, or a
production-only switch.
