# Scheduled source refresh

Implemented locally for AR-010 Phase 5. No hosted job, production credential or durable service
has been activated. The Render pilot stays in local mode. Incoming requests never run this job.

## Local verification and operation

Use Node 24, pnpm 11 and PostgreSQL server tools on PATH. From the repository root run
`pnpm sources:test` for the mandatory private-cluster tests. They supply their own clocks,
fixtures and roles. The ordinary `pnpm check` remains offline. For hands-on work follow the
[private cluster setup](source-storage.md#reproducible-verification) through `sources:migrate`
and use that shell's `ar_local_url` function. These operations except status contact Koblenz.
Run one line at a time and inspect the JSON before proceeding. The guards keep the
`set -e` shell open on exit 2 so a review candidate does not strand the private cluster.

```sh
# Inspect without a writer credential. A new database needs activation.
SOURCE_READ_DATABASE_URL="$(ar_local_url ar_source_reader)" pnpm sources:status --due || test "$?" -eq 2
# Compare due sources with the committed heads, without persistent mutation.
SOURCE_REFRESH_ENABLED=true SOURCE_READ_DATABASE_URL="$(ar_local_url ar_source_reader)" pnpm sources:check --due || test "$?" -eq 2
# Only after inspecting candidates, publish eligible declarations and validated evidence.
SOURCE_REFRESH_ENABLED=true SOURCE_REFRESH_DATABASE_URL="$(ar_local_url ar_source_writer)" pnpm sources:refresh --due || test "$?" -eq 2
SOURCE_READ_DATABASE_URL="$(ar_local_url ar_source_reader)" pnpm sources:status --due || test "$?" -eq 2
```

Use the storage runbook's cleanup block afterwards. Inspect every exit, including attention
on first population. `sources:check` and `sources:refresh` with no flags select `--due`.
Only these due modes require the switch. `sources:status` alone retains administrative
`--all` semantics. The explicit `--household`, `--area ID [--edition ID]` and `--all` check
and publication modes still force the requested registered sources. They bypass normal
eligibility, discovery gates and backoff. Reserve them for supervised investigation and
reviewed transitions. Respect any upstream retry deadline. Never schedule these modes.

## Timing and ownership

[Source refresh](../../.github/workflows/source-refresh.yml) offers `17 3,7,11,15,19,23 * * *`
UTC year-round. Check times can slip. A six-hour freshness limit for active ICS and household
attestations rules out twelve-hour spacing. Refresh at the first opportunity aged at least
two hours, since waiting another four would reach expiry. This includes upcoming editions
and older active dependencies. The API still withholds expired household checks. Calendar
stale use ends seven days after full verification. A database read renews nothing.

Koblenz uses `Europe/Berlin`. Annual catalogue and guide checks normally recur after seven
local calendar days. December 1–31 inclusive requires a successful check every local day,
including after early acceptance. Any area or household scope with expired, unknown or at
most 60 days of continuous fresh coverage triggers daily discovery even in January. Stop
counting at the first gap. Rule links, press and transition notices are daily. Start at the
first enabled opportunity. Recalculate from successful checks on each trigger, including DST,
using the fastest applicable rule. Other adapters can register different or empty windows.

One pass per opportunity, with no replay of missed ticks. Retry failed retrievals on the
first opportunity after 15 minutes doubled per consecutive failure, with up to 20% jitter,
capped at four hours. A later HTTP 429 or 503 Retry-After wins. Retryable failure never
supplies a new successful check. An unsolicited or contradictory 304 gets one unconditional
attempt. A valid 304 can reuse only its own prior representation. Recheck listing children
independently. Share identical applicable requests, including the household page. Requests
have a five-second transport deadline and adapters retain their redirect and size limits.
Each provider gets up to 384 HTTP attempts, at most 64 listing pages and the newest 32
unreviewed press articles. Review the index manually on backlog alerts.

Use direct or session-affine PostgreSQL connections. Publication takes an exclusive session
advisory lock `(174102,5)` plus the shared migration lock `(174102,1)`. No transaction spans
a download. A busy publisher exits 1. Check and status neither acquire publication locks nor
change scheduling state. Every publication still checks the committed generation, source
authority and release. A disconnect releases session ownership. Check for an unmatched
`started` row and inspect per-scope observations before the next due pass. Committed scopes
survive. A missing completion cannot prove that nothing was published.

## New publications

1. Inspect `discovery:digital` and the [municipal index](https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine-digital/).
   The adapter uses the annual components' published URLs, counts and IDs with one-based
   `page`, `limit` and `pagedBlockID`. Check each complete annual listing. Missing links alone
   cannot cancel previously admitted calendars. A conflicting identity blocks that coordinate
   until a positive match. An incomplete annual component does not authorize new entries.
2. Same-location corrections with valid supported evidence use the Phase 4 planner directly.
   A new URL, year, unsupported format, duplicate, conflict or changed transcription needs
   review. Check the original location, declared period, area, time zone and categories.
   Follow the [annual release procedure](source-storage.md#when-the-municipality-publishes-another-annual-calendar)
   including serial and digest updates. First scheduled admission requires a matching listing.
   Keep the old edition during overlap. Material changes can create partial availability
   until re-attestation. Run a due check and publication with the reviewed release before
   routing traffic to the new catalogue. Verify both periods through the read-only API.
3. Inspect the [rule page](https://servicebetrieb.koblenz.de/abfallwirtschaft/entsorgungstermine/),
   holiday tables, guides and [press](https://servicebetrieb.koblenz.de/presse/) independently.
   The guide index and transition text identify changes. They cannot verify new rules or
   determine collections. Check changed evidence manually. Never promote a downloaded digest
   or advance `announcementsReviewedThrough` automatically. It remains 2026-09-23. Repeated
   pending content retains a stable candidate signature. New checks remain in history.
4. Retry after resolving the specific issue. Examine the affected resource and its prior
   accepted check, change reasons, current periods and gaps. Invalid evidence or an outage
   cannot replace accepted validators. Verify that pending flags clear on affirmative evidence.

## Hosted prerequisites and monitoring

Only after separate authorization and [schema 003 rollout](source-storage.md#upgrade-and-release-order):

- Require a trusted protected default branch. Configure a [GitHub environment](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)
  named `source-refresh` allowing only that branch, with no tag or untrusted deployment access.
  Confirm the account supports the necessary protections and execution budget. Protect workflow,
  action and dependency changes. Do not rely on an editable workflow condition alone.
- Store `SOURCE_READ_DATABASE_URL` and `SOURCE_REFRESH_DATABASE_URL` only as environment
  secrets for the separate read-only and insert-only responsibilities. The API receives its
  reader URL separately. Keep the migration credential out of Actions. See the
  [role and URL template](source-storage.md#configuration-and-least-privilege). Never put URLs
  in command arguments, job inputs, client builds, summaries or logs.
- The repository **variable** `SOURCE_REFRESH_ENABLED` defaults to unset. Setting it to
  `true` permits scheduled writes immediately. Prepare and verify the database locally
  or in a separately authorized environment first. Dispatch on the default branch defaults
  to a dry run. Selecting `publish` explicitly permits due publication. No migration runs here.
  Unset the variable to disable future jobs. Let an in-flight publisher finish, then inspect
  history. Deactivation does not suspend expiry. Arrange supervised checks before a long pause.
- Check **Actions → Source refresh** for expected UTC starts, skips, waiting environments,
  timeouts and failures. Compare with `pnpm sources:status --due` and the last paired
  `ar_source.refresh_run` rows. Investigate any missed four-hour opportunity promptly.
  No CLI can record an event that never reached it. [GitHub scheduled events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)
  can be delayed or dropped, use the default branch and may be disabled after 60 days of
  public repository inactivity. Check enablement, branch, environment rules, secrets and
  usage limits. After recovery use one due dispatch. `/health` measures process liveness only.

CLI JSON includes trigger, run ID, checked scopes, proposed changes and reasons, actual
publication versions, attempt and verification times, coverage, due and retry times, review
candidates and errors. The summary counts scopes, including each index. A scope may both
publish one edition and flag another. Due and overdue describe entry into the pass. Overdue
means never verified, active evidence six hours old, or a missed civil check date. Unchanged
requires an actual check. An empty run adds no verification. Check mode reports plans only.
Exit 1 indicates an operational or retrieval failure, 2 means attention including unresolved
reviews or blocked activation, 0 means no such problem or an explicitly disabled skip.
The hosted step surfaces nonzero status even for repeat attention. Inspect the JSON and
job summary because a package manager may wrap the command's status.
