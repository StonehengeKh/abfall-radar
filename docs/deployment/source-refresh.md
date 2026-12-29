# Scheduled source refresh

Implemented locally through AR-010 Phase 6. No hosted job, production credential or durable service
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

[Source refresh](../../.github/workflows/source-refresh.yml) offers `17 1,3,5,7,9,11,13,15,17,19,21,23 * * *`
UTC year-round. These are execution opportunities. After a successful verification the
household group becomes eligible at 90 minutes, normally once per two hours. One missed
slot leaves about two hours of margin before the six-hour cutoff. Two misses, long delays,
backoff or an outage can still cause expiry. A failed verification can leave rules unverified
immediately. A retry is never a successful check until evidence validates again.

Active official calendars become due at three hours, normally every four. A missed slot can
make them stale at six hours. Stale use ends seven days after full verification. A database
read renews nothing. A reviewed first admission missing from a checked catalogue brings
the listing back at 90 minutes, subject to embargo and retry. After matching, ordinary
listing cadence resumes. A repeated identical entry cannot admit new files, but does not
block rechecking an already verified binding. Different identities still block that edition.

Koblenz uses `Europe/Berlin`. Annual catalogue and guide checks normally recur after seven
local calendar days. December 1–31 inclusive requires a successful check every local day,
including after early acceptance. Any area or household scope with expired, unknown or at
most 60 days of continuous fresh coverage triggers daily discovery even in January. Stop
counting at the first gap. Rule links, press and transition notices are daily. Start at the
first enabled opportunity. Recalculate from successful checks on each trigger, including DST,
using the fastest applicable rule. Other adapters can register different or empty windows.

One pass per opportunity, with no replay of missed ticks. Retry failed retrievals on the
first opportunity after 15 minutes doubled per consecutive failure, with up to 20% jitter,
capped at 90 minutes for this provider. The cap leaves 30 minutes of skew before
the next two-hour opportunity, even after four or more failures. Other providers default
to a four-hour cap unless configured. A later HTTP 429 or 503 Retry-After wins. Retryable failure never
supplies a new successful check. An unsolicited or contradictory 304 gets one unconditional
attempt. A valid 304 can reuse only its own prior representation. Recheck listing children
independently. Share identical applicable requests, including the household page. Requests
have a five-second transport deadline and adapters retain their redirect and size limits.
Each provider gets up to 384 HTTP attempts, at most 64 calendar listing pages, eight press
pages and 64 outstanding or individually tracked articles. A backlog beyond the bound
makes the check incomplete. Reconcile the backlog manually before relying on coverage.

Use direct or session-affine PostgreSQL connections. Publication takes an exclusive session
advisory lock `(174102,5)` plus the shared migration lock `(174102,1)`. The runner awaits
release of each acquired lock on the owning session before discarding the connection,
including on partial acquisition or failure. No transaction spans a download.
A busy publisher exits 1. Check and status neither acquire publication locks nor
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
   or advance `announcementsReviewedThrough` automatically. Repeated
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
  exactly `true` permits scheduled writes immediately. GitHub [compares strings without
  case sensitivity](https://docs.github.com/en/actions/reference/workflows-and-actions/expressions).
  The first shell step requires the literal lowercase value and exact branch before checkout
  or any credentialed step. Case variants fail that guard. Ordinary disabled runs skip the job
  without allocating a runner. The three action revisions are pinned to commits. Prepare and verify the database locally
  or in a separately authorized environment first. Dispatch on the default branch defaults
  to a dry run. Selecting `publish` explicitly permits due publication. No migration runs here.
  Unset the variable to disable future jobs. Let an in-flight publisher finish, then inspect
  history. Deactivation does not suspend expiry. Arrange supervised checks before a long pause.
- Check **Actions → Source refresh** for expected UTC starts, skips, waiting environments,
  timeouts and failures. Compare with `pnpm sources:status --due` and the last paired
  `ar_source.refresh_run` rows. Investigate any missed two-hour opportunity promptly.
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
For due commands, exit 1 indicates a technical failure. Exit 2 requires intervention for
blocked admission, a conflicting publication or an unverified layout. Exit 0 includes
successful checks with advisory notice reviews and disabled skips. Inspect `enabled`,
`checked` and `summary` separately. `advisory` is a subset of `pendingReview`. Find a
changed notice under `discovery:press` in the job summary. The JSON includes `changed`
and the current candidate fingerprint. Run `pnpm sources:status --due` even when the last
job succeeded. Check the command's JSON if the package manager wraps a nonzero exit.

## Notice review

1. Open the [press index](https://servicebetrieb.koblenz.de/presse/) and its linked
   [archive](https://servicebetrieb.koblenz.de/presse/pressearchiv/). The adapter follows
   the actual archive link and supported same-origin next-page links. The press index
   stores the archive destination inside a deferred icon tile. Only this navigation
   structure may contribute the exact same-origin archive path. Never import articles,
   dates or bodies from hidden components. Check both pages and investigate an absent
   previously recorded link. Repeated pages,
   unrecognized continuations, failed children and exhausted limits need investigation.
   Incomplete runs do not advance successful verification. Restore access or review the
   parser change, then run one due check and publication after the retry deadline.
2. Take each dated slug, bracketed Berlin publication date and complete digest from
   `issues`. The date embedded in the URL can differ from the publication date.
   Either date beyond the cutoff is enough to require inspection. Resolve the listed path against
   `https://servicebetrieb.koblenz.de`. Check the article, attachments, date, routes, waste
   streams and substitutions against the accepted ICS or household table. Record the URL,
   digest, reviewer, date, applicable period, decision and supporting evidence in review.
   The digest covers visible article text and reference URLs. It excludes narrowly
   recognized index navigation and the literal press-index suffix on the municipal
   hotline footer. Article moves keep the same slug. A changed slug, date, linked
   destination, exception or ambiguous footer needs review. Recompare old hashes
   before recording any decision. The digest cannot verify bytes at linked URLs.
3. Record each explicit owner decision in the [decision register](../tasks/AR-010-automated-source-refresh.md#owner-decisions-on-municipal-announcements).
   Include the slug (final path segment), Berlin publication day, full SHA-256 and decision
   reference in `reviewedNotices` in `packages/data-providers/src/node/koblenz/press-history.ts`.
   Verify the aggregate pin in `press.test.ts` against the independent decision record. Never
   mark unresolved contradictions as informational. For material changes withhold dependent
   use, escalate to the operator and resolve the binding or rule with reviewed evidence first.
   Follow the storage release procedure for changed definitions and pins. Confirm the
   checked result through the API. Only separately reviewed evidence for the entire period
   may advance the human cutoff. The owner authorized 2026-12-19 for both editions.
4. An edited notice reopens at a different digest. Disappearance retains the prior unresolved
   item. Compare history by provider, resource `press` and generation. A vanished article
   requires separate confirmation from the operator. Prior short digests from Phase 5 cannot
   authorize a new decision. Resolve uncertain cases before activation. Announcement discovery
   does not interpret articles or modify collections. A green run is no editorial approval.

Do not grow `legacyListings`. These 76 day/slug pairs preserve the earlier period
boundary through 2026-09-23. They have no individual body hashes. Previously unseen
historical items enter review even on first installation. The twelve individually
reviewed articles are fetched again on every due press check, including in the archive.
Investigate conflicting card dates. A missing date on an otherwise matching article
uses the recorded publication day.

For the authorized release on schema 003, stop older writers and use the new release
for `pnpm sources:status --due` and `pnpm sources:check --due` with the reader.
After separate operational authorization use `pnpm sources:refresh --due` with the
restricted writer. Use the switch and roles above. Verify the committed review date
on both household editions, household declaration 2 and the next completed press
observation. Old issues may still show until the press check is due. Investigate
any remaining item individually. Never delete discovery history to clear a warning.

## Replay and interruption

For `revision-regressed` compare accepted and observed hashes and the last coverage check.
Use `sources:status --area ID` and the publication changes to isolate the edition. Ask the
municipality to restore the accepted file or issue a valid stronger revision with the
intended correction. Check a scoped dry run, then let the due publisher re-read it.
A lower sequence cannot clear a cancellation, even after expiry. Never reset history,
copy an old validator, extend freshness or create a new identity to evade this rule.
Escalate a genuine UID or source change as a reviewed release. After interruption check
the last paired trigger and each scope before running the due command once. An unmatched
start warrants investigation even when another job has since succeeded.

## Pilot requirements

Check repository visibility and plan capabilities before loading any secrets.
[GitHub environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)
and [deployment branches](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments#deployment-branches-and-tags)
must both be available. Verify the default branch and environment rules independently.

| Repository | Minimum configuration |
| --- | --- |
| Public | Free can use environment secrets and deployment branch restrictions. Use standard hosted Linux runners. Keep the environment restricted to the protected default branch. The owner must explicitly permit public visibility. |
| Private | Use personal Pro, organization Team or a qualifying Enterprise plan with the same protections. Confirm the organization permits scheduled Actions. Private Free lacks these environments. Keep scheduling disabled there. |

Do not copy the secrets into ordinary repository secrets to sidestep plan restrictions.
Another workflow on a writable branch could read them. Prefer retaining private visibility
and deferring activation if the environment cannot be secured. Keep the publisher separate
from the migration role. Verify the pinned actions and review dependency changes. Frozen
installation skips lifecycle scripts. The CLI itself still executes trusted dependencies.

The [schedule](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)
can be delayed or dropped. Public schedules can be disabled after 60 inactive days.
Monitor independently of job success. Compare UTC opportunities at minute 17 of odd
hours with the Actions history and paired database entries. Investigate a missing start
within one slot, check the last successful household verification and contact the operator
if evidence expires. Confirm the workflow is enabled and secrets are available. Reactivate
only after authorization. Deactivate by removing the opt-in variable and verify the next
job skips. Let a running publisher finish. Never shift a check time manually.

At 360 opportunities per 30 days, budget 360–1,080 billed minutes assuming 1–3 minutes
each. At the [listed Linux rate](https://docs.github.com/en/billing/reference/actions-runner-pricing)
of USD 0.006/min this is USD 2.16–6.48 before [included private usage](https://docs.github.com/en/billing/concepts/product-billing/github-actions)
and excludes subscription, CI and hosting. Recheck the plan, budget and actual job times.
A local 31-day replay with both annual editions healthy averaged 471 logical requests
and 903 HTTP attempts per day with recorded redirects. The writer received about
2.01 GB from PostgreSQL in that replay. Allow additional transfer for API reads,
manual checks and failures. Re-measure after a release or changes in publication size.
