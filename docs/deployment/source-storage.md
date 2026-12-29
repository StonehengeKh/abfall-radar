# Source storage and recovery

AR-010 uses an explicit publisher and read path. Phase 5 adds a disabled-by-default
[due-only runner](source-refresh.md). The Render pilot stays in `local` mode. No database is required
for `pnpm test`, `pnpm check` or a default development server.

## Reproducible verification

Use Node 24, pnpm 11 and PostgreSQL server tools on PATH as a non-root user. Tested with
PostgreSQL 18.4 from Postgres.app on macOS. From the repository root run

```sh
command -v initdb pg_ctl psql
postgres --version
pnpm install --frozen-lockfile
pnpm sources:test
```

`sources:test` creates an empty private cluster under `/tmp`, disables TCP, creates disposable
roles, uses only local ICS and document fixtures, runs separate API processes on ephemeral
loopback ports and stops and removes the cluster on exit. It ignores supplied database URLs.
The connection-loss warning in the interrupted-writer case is expected. Use a single test run.
A missing server tool is a failed prerequisite. The CI Verify job requires this command after
`pnpm check` on pull requests and main pushes. Run both before requesting closure. Missing
PostgreSQL binaries, migration failures or failed child processes must fail verification.
The last line from the test script confirms completion of the PostgreSQL checks. It runs the
populated 001 upgrade, release simulations and CLI failure matrix after the original suite.
On Postgres.app, if needed, prepend `/Applications/Postgres.app/Contents/Versions/latest/bin`
to PATH. No database URL, hosted database or pre-existing server is needed.

## Manual development session

The following shell example creates a **new disposable local cluster**. Never reuse an existing
server. Use a dedicated shell and keep it open. Local trust here relies on the private directory,
socket permissions and disabled TCP. Do not copy that authentication policy to a shared server.

```sh
set -eu
umask 077
AR_PG_DIR="$(mktemp -d /tmp/abfall-radar-dev.XXXXXXXX)"
initdb -D "$AR_PG_DIR/data" -U bootstrap --auth-local=trust --auth-host=reject --no-locale -E UTF8
cat >> "$AR_PG_DIR/data/postgresql.conf" <<EOF
listen_addresses = ''
unix_socket_directories = '$AR_PG_DIR'
unix_socket_permissions = 0700
shared_buffers = '16MB'
max_connections = 20
EOF
pg_ctl -D "$AR_PG_DIR/data" -l "$AR_PG_DIR/server.log" -w start
psql -X -v ON_ERROR_STOP=1 -h "$AR_PG_DIR" -U bootstrap -d postgres <<'SQL'
CREATE ROLE ar_source_reader LOGIN;
CREATE ROLE ar_source_writer LOGIN;
CREATE ROLE ar_source_migrator LOGIN;
REVOKE ALL ON DATABASE postgres FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE postgres TO ar_source_migrator, ar_source_writer, ar_source_reader;
GRANT CREATE ON DATABASE postgres TO ar_source_migrator;
SQL
ar_local_url() {
  printf 'postgresql://%s@localhost/postgres?host=%s' "$1" "$AR_PG_DIR"
}
SOURCE_MIGRATION_DATABASE_URL="$(ar_local_url ar_source_migrator)" pnpm sources:migrate
SOURCE_READ_DATABASE_URL="$(ar_local_url ar_source_reader)" pnpm sources:status || test "$?" -eq 2
```

The following commands **contact the municipality**. `check` reads and reconciles without writing.
`refresh` performs its own retrieval and publishes using the same planner. Use one area first.
Inspect any pending reason before continuing. To continue inspecting a failed check in this shell,
capture its status with `|| result=$?`. The application exits 1 on configuration, storage or
concurrency failure and 2 when a completed scope needs attention. pnpm can wrap a nonzero exit.
Output is one JSON record per scope followed by a summary, plus package-manager output.
`succeeded` counts completed operations. Its `attention` subset includes recorded upstream
failures and pending reviews for check or refresh. `failed` counts operations unable to complete.
Inspect resource outcomes as well as the process exit. Status is inspection only. It also
returns 2 for recorded failures, pending evidence or any non-current declaration, including
`activate` on an empty database. Capture that expected status before continuing under `set -e`.

```sh
SOURCE_READ_DATABASE_URL="$(ar_local_url ar_source_reader)" pnpm sources:check --area koblenz-neuendorf
SOURCE_REFRESH_DATABASE_URL="$(ar_local_url ar_source_writer)" pnpm sources:refresh --area koblenz-neuendorf
SOURCE_REFRESH_DATABASE_URL="$(ar_local_url ar_source_writer)" pnpm sources:refresh --household
SOURCE_READ_DATABASE_URL="$(ar_local_url ar_source_reader)" pnpm sources:status --area koblenz-neuendorf
pnpm --filter @abfall-radar/api build
SOURCE_STORAGE=postgres SOURCE_READ_DATABASE_URL="$(ar_local_url ar_source_reader)" \
  NODE_ENV=production HOST=127.0.0.1 PORT=3210 pnpm --filter @abfall-radar/api start
```

From a second terminal check the running server. Adjust the dates to the published editions.

```sh
curl -fsS 'http://127.0.0.1:3210/health'
curl -fsS 'http://127.0.0.1:3210/ready'
curl -fsS 'http://127.0.0.1:3210/api/v1/providers/koblenz-servicebetrieb/service-areas/koblenz-neuendorf/collection-events?from=2026-12-23&to=2027-01-31&coverage=partial'
curl -fsS 'http://127.0.0.1:3210/api/v1/providers/koblenz-servicebetrieb/household-rules'
```

Stop only the foreground API with Ctrl-C. The scope `--area koblenz-neuendorf --edition calendar-2027`
selects a single registered source for checking or refreshing. Status reports the entire coherent
area. For deliberate full initial population use `--all` once instead of the two refreshes above.
It processes household and the registered areas sequentially. There is no implicit full refresh.

```sh
SOURCE_REFRESH_DATABASE_URL="$(ar_local_url ar_source_writer)" pnpm sources:refresh --all
SOURCE_READ_DATABASE_URL="$(ar_local_url ar_source_reader)" pnpm sources:status || test "$?" -eq 2
```

To inspect history locally and then discard **only this example's cluster** run

```sh
psql -X -h "$AR_PG_DIR" -U ar_source_reader -d postgres <<'SQL'
SELECT provider, scope, version, accepted_at, fingerprint FROM ar_source.publication ORDER BY 1,2,3;
SELECT provider, scope, generation, version, outcome, completed_at, due_at
FROM ar_source.observation ORDER BY 1,2,3;
SELECT provider, scope, revision, generation, fingerprint, reason
FROM ar_source.declaration ORDER BY 1,2,3;
SQL
pg_ctl -D "$AR_PG_DIR/data" -m fast -w stop
case "$AR_PG_DIR" in /tmp/abfall-radar-dev.????????) rm -r -- "$AR_PG_DIR" ;; esac
unset AR_PG_DIR
```

## Configuration and least privilege

Supply a connection through the process environment only. Never pass it in command arguments, a client
environment, a log, a build input or a repository file. For a future dedicated shared database,
an administrator must create the roles first and restrict public access as above on that database.
Use a trusted private secret manager for login credentials. Do not share ownership, role membership,
superuser privileges, schema creation or public schema writes with either application role.

| Environment variable | Only needed by | Minimum privileges |
| --- | --- | --- |
| `SOURCE_MIGRATION_DATABASE_URL` | `sources:migrate` and maintenance apply | CONNECT and CREATE on the dedicated database, ownership of `ar_source` and its objects |
| `SOURCE_REFRESH_DATABASE_URL` | `sources:refresh` | CONNECT, schema USAGE, SELECT on all six tables and INSERT on publication, observation, declaration, discovery and refresh_run |
| `SOURCE_READ_DATABASE_URL` | API, `sources:status`, `sources:check` and maintenance preview | CONNECT, schema USAGE, SELECT on all six tables |

Use a direct standard PostgreSQL endpoint and a URL of the form
`postgresql://<role>:<encoded-password>@<host>:<port>/<database>?sslmode=verify-full`.
Use DNS names matching the certificate, a trusted CA and an alphanumeric database name with
optional hyphens or underscores. The driver requires verified TLS for remote hosts. Use Node's
trusted CA configuration if a private CA is needed. Only loopback and local sockets permit cleartext.
Unsupported parameters and weaker remote SSL modes fail validation. See
[node-postgres TLS](https://node-postgres.com/features/ssl) and
[PostgreSQL privileges](https://www.postgresql.org/docs/18/ddl-priv.html).

`SOURCE_STORAGE=postgres` requires the reader URL. Supplying the URL alone selects PostgreSQL.
`SOURCE_STORAGE=local` and a reader URL together are invalid. Production must choose a mode.
Local retrieves requested sources on demand and loses its ledger on restart. The persistent API
has no upstream fallback or write path. Each API pool allows four connections with a 2 s
connection wait, 3.5 s statement timeout, 2 s lock timeout, 4.5 s query timeout, 5 s idle
transaction timeout and 10 s idle connection lifetime. Budget for each replica and publisher.
SIGTERM and SIGINT close Fastify and the pool. The health endpoint is liveness only.

## Upgrade and release order

1. Inventory the schema and binaries. Stop publishers. Roll out the Phase 5 bridge reader
   on exact 001 or 002, check both endpoints and drain older binaries before installing 003.
   The Phase 4 reader rejects 003. The new reader can use 001, 002 and 003. All new operations
   including status require 003.
2. As schema owner run `pnpm sources:migrate` with `SOURCE_MIGRATION_DATABASE_URL` set.
   002 adds declaration history and 003 adds discovery and trigger records. Neither rewrites
   existing observations. Verify a repeat is a no-op. A reader or writer URL must fail even
   when current. After 003 the rollback floor is this bridge release. Never delete migration
   records to trick old code.
3. For this upgrade, activate the original reviewed catalogue first. For later releases deploy the
   new reader and publisher together. Keep the prior compatible readers available until tested.
   Use `pnpm sources:status --all` and compare active and proposed serials, hashes, applicable
   coverage and resource checks. An unactivated scope reports `activate`. Review the dry run,
   refresh the intended scopes and verify `current` and the activation generation. The ordinary
   refresh is the transition operation. It can activate a reviewed declaration even if upstream
   fails. Only a successful applicable check can verify that source. Review pending reasons and
   real responses before routing traffic. Keep writers at the highest activated release.
4. To roll back a compatible application, stop its writes first. Return to the compatible 003-aware
   readers. They can serve compatible known calendars and the committed household rule set.
   They cannot extend their catalogue with an unknown year. Incompatible editions can remain
   unavailable. Restore the newer publisher and reader to recover that coverage. Redeployment
   with the same serial and hash reuses the activation. To undo a mistaken definition, deploy
   a newly reviewed higher serial and refresh. Reintroduced editions require a whole check.
   Municipal corrections still require authoritative revisions. A future incompatible payload
   or schema needs its own bridge before rollout.

### When the municipality publishes another annual calendar

Review the municipal listing and the actual files for each area. Confirm edition identity,
period, exact allowlisted locations, MIME types, time zone, mapping and declared categories.
Add the evidence and new stable edition IDs to the provider catalogue. Retain the previous
year through overlap. For household changes independently review and transcribe the published
parity and table, pins, period and replacement authority. Never derive them from last year.
Keep `announcementsReviewedThrough` at 2026-12-19 until a further owner decision.
The [owner decisions](../tasks/AR-010-automated-source-refresh.md#owner-decisions-on-municipal-announcements)
advance household declaration 1 to 2 on schema 003. No new migration is needed.
Activate with the new writer. A compatible older reader sees the stored date.
Keep older publishers stopped during rollback. They cannot reverse declaration 2.
The metadata transition alone does not attest or extend the life of either edition.
Increment `calendarRevision` or `household.revision` in
`apps/api/src/sources/registration.ts` with the corresponding code change. Include tests and
independent review. Record the new aggregate digest against that serial in `policy.test.ts`.
Even a credit-only edit needs a new serial. See [discovery and admission](source-refresh.md#new-publications)
before considering a forced administrative operation.

After deployment use the scoped credentials from the roles table in separate environments.
The following commands contact the sources except for status. Run an area first, then all
reviewed scopes if the catalogue change is city-wide. Use a whole area for release transitions.
An edition filter limits retrieval only, while activation applies to the whole scope.

```sh
pnpm sources:status --all
pnpm sources:check --area koblenz-neuendorf
pnpm sources:refresh --area koblenz-neuendorf
pnpm sources:status --area koblenz-neuendorf
pnpm sources:check --all
pnpm sources:refresh --all
pnpm sources:status --all
```

Compare actual API coverage at both sides of the boundary, a moved collection, a gap if any,
the new horizon and household checks. Retire a year only through a later reviewed catalogue
revision. Keep its edition ID reserved. Old ledger leaders, cancellations and revision ceilings
remain in history. A changed URL, origin, period, mapping or other material input makes old
files and validators ineligible. Require a complete validated retrieval. A name or attribution
change alone does not reset verification. No URL, rule or serial can be supplied on the CLI.

### Recover a partial batch

`--all` processes household and the 34 registered areas sequentially. A scope failure emits
`provider`, `scope` and `error.code`, then processing continues. Exit 1 takes precedence over 2.
Completed scopes stay committed. Inspect status and rerun only failed or pending scopes, using
`--household` or `--area ID`. A global configuration, privilege, migration or connection failure
stops the batch. Check status after restoring access, including when a commit reply was lost.

- For `older-release` restore the newer writer. For `revision-reused` compare the reviewed
  inputs and publish a new serial. For `invalid-declaration` correct the reviewed catalogue.
- For `stale-plan`, `transaction-conflict` or `lock-timeout` inspect competing operations and
  retrieve again. PostgreSQL advisory locks are cooperative. A trusted reader can also hold
  one despite having no write privileges. Restrict access to dedicated roles, investigate
  contention via `pg_locks` and respect the two-second lock timeout. Never stop unrelated sessions.
- For `invalid-source-state` or `publication-rejected` inspect the scope’s immutable history
  and schema as an administrator. Resolve corruption through a reviewed repair migration.
  Never mutate a published row from the application.

## Migration, cutover and recovery

1. Run `sources:migrate` as migrator before population. Apply numbered SQL files in order.
   Add a new script and its SHA-256 to the migration list in `src/sources/postgres.ts` for each
   schema change. Never edit an applied script. The transaction holds an exclusive migration
   advisory lock. Repeating the command on matching history does nothing. A failed transaction
   rolls back. Resolve missing roles or grants and rerun. On unexpected history or partial schema
   stop writers, inspect `ar_source.migration` and the actual tables as administrator, compare with
   the trusted release and use a reviewed repair migration. Never forge a checksum to force a start.
2. Before any separately authorized cutover, populate and compare status with the expected catalogue.
   Verify both sides of rollover, complete and partial coverage, unexpired checks, household
   verification, review flags, and an API restart with the same database. Resolve pending conflicts
   using the actual publication. A successful check alone cannot clear a disputed UID.
3. Switch readers together to a populated primary. Avoid mixing local and durable readers behind
   one origin. Keep the compatible API ahead of browser rollout. No request pins a client to a
   process. Verify schedule reads, not just health. Do not cut over until Phase 5 can sustain
   freshness. Neither a workflow nor any remote configuration is enabled here.
4. Missing, unreachable or incompatible storage yields sanitized 503 responses. Restore access,
   check the schema and retry. A subsequent request obtains a healthy connection. Empty schedules
   without source evidence are unavailable. Invalid sources can return 502, and independent periods
   remain available through partial requests. A calendar check is fresh for six hours unless a
   failure intervenes. Stale use ends seven days after the last full check. Household check results
   expire at six hours. During an upstream outage, a new household attempt can report unverified
   under the existing policy. A known mismatch stays changed.
5. On a stale plan or unknown commit outcome inspect status and history, then retrieve and plan
   again. Compare versions using `publication.state` and `changes` together with the linked
   `observation.resources`. Roll application code back only to a compatible reader with matching
   schema history. For incompatible schema changes use a reviewed forward migration. A data
   rollback is a compensating publication backed by a stronger official revision or a reviewed
   higher declaration serial. Preserve high-water marks and history. Never point clients
   at an old generation or silently switch to local mode to hide an outage.
6. Keep history by default. Review growth and exceptional cases before using maintenance.

## Maintenance

Schema 003 already supports these operations. No migration or new grant is required.
Use the reader URL for preview. Supply the migration URL only in the separate authorized
maintenance session. Keep it out of Actions and the API. No automated job applies cleanup.

```sh
pnpm sources:maintain --days 90
# Inspect cutoff and candidate counts, then in the owner session only
pnpm sources:maintain --days 90 --apply
pnpm sources:maintain --days 90
```

Retention defaults to 90 days, range 30–3650. Preview never deletes. Apply re-evaluates
the candidates under the publisher and migration fences in a single transaction. Each pass
removes at most 1,000 older equivalent unchanged observations and 1,000 uneventful
started/completed run pairs. Repeat preview and authorized apply for remaining batches.
A failed transaction rolls back. After losing confirmation, preview again before repeating.
If blocked, wait for the other operation and inspect the active sessions. Do not terminate
unrelated connections.

Keep at least the last observation per UTC day. Only adjacent clean generations of one
version with matching evidence, validators and checks and nondecreasing ordering stamps
qualify. Declarations and their activation generations, publications, disputes, failures,
all discovery records and interrupted runs remain. Retain the newest completion and
pairs with publication, failure, blocked work or non-advisory review. A pair with only
advisory reviews may expire. Its counters contain no item evidence. The article slug,
digest and issues live in `ar_source.discovery` by provider, resource and generation,
independently of the pair. Inspect those records when a notice outlives a run. Generation gaps after maintenance are normal. The latest head stays intact.
This trades per-check timestamps inside an unchanged day for space. Skip cleanup when
a full operational audit is required. PostgreSQL may reuse space without shrinking files.
Monitor heap, TOAST and indexes, especially after new releases or repeated failures.

```sql
SELECT relname, pg_table_size(oid) AS table_bytes, pg_indexes_size(oid) AS index_bytes
FROM pg_class WHERE relnamespace='ar_source'::regnamespace AND relkind='r'
ORDER BY relname;
```

## Schedule read limits

`SOURCE_READS_PER_SECOND` (1–100, default 8) caps schedule SQL dispatches per API
process. At the default rate successive statements start at least 125 ms apart.
An idle reader can start immediately. One statement runs at a time for schedule
traffic. Readiness has separate admission at one probe per second with a burst of
twelve. Both share the four-connection pool. Use `/health` for liveness.

The waiting and active queues each hold up to 512 callers across 48 provider and
scope pairs. The waiting group has 1.5 seconds from its first arrival for admission.
Between statements the reader admits callers in order, coalescing requests for
the same scope. A caller arriving during SQL must wait for another snapshot.
An active scope has at most six seconds from its first request, including admission
and every slice. Callers joining a pending scope share its remaining time. Database
statement and driver query limits remain 3.5 and 4.5 seconds.

Each statement allows at most six publication payloads. Extra resident keys can
be checked alongside them. A changed fingerprint outside the six gets a fresh
read in its original queue position. No data from that check enters the response.
A SQL error fails the callers in that statement. Other admitted slices can proceed
and already validated scopes remain resident. A malformed row fails separately.
There is no automatic SQL retry on timeout. A client may still exhaust its single
recovery attempt under sustained pressure.

The schedule reader and the readiness probe each retain up to 48 hints of at most
512 KiB serialized UTF-8 each. Evict the least recently used hint first. Serve
larger heads without retention. This gives a 24 MiB serialized ceiling per cache,
excluding decoded objects, active reads and HTTP responses. Memory and
database budgets multiply with replicas. Residency has no time limit. Every read
requires PostgreSQL to confirm the schema and head. Matching generation, completion
time and fingerprint allow reuse. A new observation with the same fingerprint
refreshes only the metadata on the wire and the reader verifies the assembled head.
Compute ranges and evidence age for every response. Database failure cannot authorize
cached data. Keep append-only permissions. Restart readers after an administrative restore.

The six-scope limit allows variable byte counts. Larger ledgers and more editions can make even
one scope slow. Monitor the largest slice, total burst traffic, query time, peak RSS,
queue failures and active connections. Subdivision can add latency to healthy cold
bursts. A cold process still reads all requested publications once. Increasing the
dispatch rate will not repair an inadequate link.

Inspect the problem code alongside HTTP status and request ID.

- 503 `SERVICE_BUSY` means the waiting group filled or expired. Check query
  latency, load, pool saturation and host capacity before changing the limit.
- 503 `STORAGE_UNAVAILABLE` means accepted storage cannot be read safely.
  Check `/ready`, reader grants, migrations and connectivity. Both local errors
  send `Retry-After: 1`. Shared pressure does not identify a client for a 429.
- 503 `SOURCE_NOT_VERIFIED` indicates missing or expired household verification.
  Inspect `pnpm sources:status`. A 503 `UPSTREAM_SOURCE_UNAVAILABLE` or 502
  `UPSTREAM_SOURCE_INVALID` concerns municipal evidence. Inspect period states
  on a partial 200 before treating missing dates as empty.

Run `pnpm sources:test` on an isolated development host. The reminder-load suite
exercises cold, warm and distributed access and a deliberately saturated group.
Replicas multiply the budgets. Forwarded IPs carry no authority. Add edge controls
and usage alerts before broad exposure. This protects PostgreSQL work, while
catalogue traffic, response generation and sustained abusive demand can still
consume compute or a hosted quota.

### Pre-exposure capacity check

Only after separate authorization, use an isolated staging API and PostgreSQL in
the intended regions, tiers and TLS configuration. Keep scheduling off, use controlled
accepted inputs of representative size and the restricted reader, and block municipal
egress. Establish cost, traffic and stop limits with the operator first.

1. Check liveness, readiness, migrations and resource headroom. Collect a correct
   reference response per area. Check the household date against the fixture clock.
   Measure query counts, duration and aggregate database egress across all sockets.
2. On a fresh API process start one request per area together. Then restart it for
   200 clients distributed across the areas starting inside one second. Each client
   requests providers, areas, the 90-day partial calendar and household rules.
   Keep the shipping deadlines and at most one reminder retry respecting `Retry-After`.
   Use an isolated test sink for notifications.
3. Compare every response with the references. Record HTTP and whole-client tail
   latency, retries and completed reminders. Repeat warm and after more than a minute
   idle. Cancel one fixture event and check the next read across instances. Verify
   no duplicate and no old date, and that unchanged calendars are not transferred again.
4. Require the complete cold and warm runs with no wrong, rejected, missing or timed-out
   clients and one schedule statement in flight per process. Investigate any slice near
   one second or rising pressure before exposure. Stop on saturation, unexpected egress
   or authority discrepancies. Keep traffic off, restore the previous release if needed
   and improve placement or capacity before retesting. Local results do not qualify a host.

### Storage reference

For scale, 31 days of local two-edition December replay allocated about 16 MB of
tables and indexes for the five source tables. Operational run pairs alone occupied
0.29 MB. After a simulated retention horizon only two pairs remained and all
155 discovery records remained. Allocation stayed flat immediately after deletion.
Use the queries above and inspect size trends under real churn. Provision headroom
for publication history, bloat, backups and outages before onboarding additional areas.
