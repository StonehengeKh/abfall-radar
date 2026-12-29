# AR-010: Automated source refresh and year rollover

- Status: **In progress.** Phase 2 (household rule editions) was approved and committed as
  `e3c2cfd`. Phase 3 revision 8 was independently approved and committed locally as `6012556`.
  Phase 4 revision 1 was independently approved and committed locally as `2c67e4b`.
  Phase 5 was independently approved and committed locally as `a129f3a`.
  Phase 6 revision 2 was independently approved for local commit `9a7dd21`.
  The independently approved F3 follow-up is committed locally as `818f413`.
  Codex records the owner decisions for independent Claude Code review. The branch remains
  unmerged and undeployed. The extension has not been published.
- Owner handoff (2026-12-24) — Codex implements Phase 3 revisions 7–8 and Phases 4–6.
  Claude Code reviews independently. Phase 4 revision 1 addresses the initial change request.
- Branch: `feat/source-refresh-and-year-rollover`, from `main` at `20a1b89`
- Decision: [ADR 0008](../decisions/0008-source-editions-and-refresh.md)

## Goal

The product survives a municipality publishing a new year: it serves each published year from that
year's own evidence, withholds only what is genuinely in doubt, and keeps its sources current without
waiting for somebody to open a page.

## What went wrong, and why it is three problems

On 2026-12-09 the Koblenz operator published 2027 beside 2026. Read live on 2026-12-17:

1. **A sound year was withheld because another year appeared.** `parityRule` matched the parity
   sentence across the whole page. Two sections present produced
   `gilt-fuer:2026|gilt-fuer:2027|geraden:braune|ungeraden:grauen|geraden:grauen|ungeraden:braune`
   (`d1cd4367…`) instead of the pinned `9b87516b…`, so every household date in the product was
   withheld — including all of 2026, about which nothing had changed.
2. **2027's rule is the inverse of 2026's.** 2026 is a 53-week ISO year, so ISO 2026-W53 and ISO
   2027-W01 are consecutive **odd** weeks. Extrapolating would put the grey bin out twice running.
3. **Nothing refreshes without a person.** Every source is read on demand, with no durable record, so
   a new publication is noticed only when somebody looks.

## Source evidence

Read live on 2026-12-17. Evidence is separated from interpretation throughout.

| Source | URL | What it states |
| --- | --- | --- |
| Schedule page | `…/abfallwirtschaft/entsorgungstermine/` | Two self-contained sections, one per year, each naming its year, both parity halves and its own table link. |
| Holiday shifts 2026 | `…/downloads/abfallratgeber-zusatzinformationen/feiertagsverlegungen-2026.jpg` | The 2026 table. SHA-256 `92337b89…`, unchanged from AR-007. |
| Holiday shifts 2027 | `…/bilder/abfallratgeber/2027-feiertagsverlegungen.png` | The 2027 table. SHA-256 `0fe26e0d…`, 229 918 bytes, 1005×1493, EXIF copyright "Kommunaler Servicebetrieb Koblenz". Served as `image/jpeg` despite the `.png` path. |
| Transition notice | `…/abfallwirtschaft/neues-fuer/neues-fuer-2027/` | Page `dateModified` 2026-12-09. States: "Das Jahr 2026 hat 53 und nicht wie üblich 52 Wochen. Somit folgen zum Jahreswechsel 2026/27 zweimal „ungerade" Kalenderwochen (KW) aufeinander (53. KW / 1. KW). Daher ändert sich der Leerungsrhythmus von Biotonne und Restabfalltonne in 2027: Braune Tonne – ungerade Kalenderwochen; Graue Tonne – gerade Kalenderwochen." |
| Brochure 2027, page 23 | `…/downloads/broschueren/` | The same table as extractable text, and the parity rule again. Corroborates every 2027 row. |
| Press announcements | `…/presse/` | A single complete index, 47 items, newest **17.11.2026**. |

**Interpretation, stated as such.** The 2027 Neujahr row enumerates 26.12.2026–02.01.2027 and draws an
arrow over **one** cell only, so 28.–31.12.2026 are read as collected normally; together with the
transition notice placing ISO 2026-W53 in the old rhythm, the 2026 edition's coverage was extended from
2026-12-26 to **2027-01-03**, the Sunday that closes that week. The 2027 edition stops at **2027-12-26**,
short of ISO 2027-W52, which straddles into 2028 and which the operator's own habit says the 2028 table
will describe. Neither boundary is a municipal statement.

## Owner decisions on municipal announcements

On 2026-12-29 the owner authorized these twelve exact publications and advanced
`announcementsReviewedThrough` from 2026-09-23 to **2026-12-19** for both household
editions. Each row completes the decision reference `AR-010/2026-12-29/NN` in
[`press-history.ts`](../../packages/data-providers/src/node/koblenz/press-history.ts).
Evidence record `AbfallRadar-AR-010-announcement-owner-decisions-2026-12-29.md`
has SHA-256 `2d5c222ad679ed6ac91a459bf25ff66f4d11dc701347975b14462e10425efb7b`.
Dates are Berlin publication days. The URL dates differ for 09, 10 and 12.

| NN | Published | Official notice | Owner decision |
| --- | --- | --- | --- |
| 01 | 2026-10-08 | [Internationaler Tag der Reparatur am 17. Oktober 2026](https://servicebetrieb.koblenz.de/presse/2026-10-08-internationaler-tag-der-reparatur/) | Informational. No collection changes. |
| 02 | 2026-10-21 | [Schadstoffsammelstelle schließt am 29. Oktober früher](https://servicebetrieb.koblenz.de/presse/2026-10-21-schadstoffsammelstelle-schliesst-frueher-am-29-oktober/) | Facility hours only. No collection changes. |
| 03 | 2026-10-22 | [Den Garten fit machen für den Winter](https://servicebetrieb.koblenz.de/presse/2026-10-22-den-garten-fit-macchen-fuer-den-winter/) | Garden-waste dates agree with the official calendars. |
| 04 | 2026-10-26 | [Wertstoffhof schließt früher am 27. und 28. Oktober](https://servicebetrieb.koblenz.de/presse/2026-10-26-wertstoffhof-schliesst-frueher-am-27-und-28-oktober/) | Facility hours only. No collection changes. |
| 05 | 2026-10-29 | [Was Asphalt mit Schusswesten gemeinsam hat](https://servicebetrieb.koblenz.de/presse/2026-10-29-faserverstaerkter-asphalt-fuer-laengere-lebensdauer/) | Informational. No collection changes. |
| 06 | 2026-11-06 | [24 leuchtende „Türchen“ am Rathausdach](https://servicebetrieb.koblenz.de/presse/2026-11-06-24-leuchtende-tuerchen-am-rathausdach/) | Informational. No collection changes. |
| 07 | 2026-11-11 | [Horchheim: Hinweis zu mobiler Sammlung von Elektro-Kleinteilen und Schadstoffen am 21.11.2026](https://servicebetrieb.koblenz.de/presse/2026-11-11-horchheim-anderer-standort-der-mobilen-sammlung-von-elektrokleinteilen-und-schadstoffen/) | Acknowledge the historical location discrepancy below. Leave past and future schedules intact. |
| 08 | 2026-11-17 | [Grünschnitt-Kompostieranlage am 26. November 2026 geschlossen](https://servicebetrieb.koblenz.de/presse/2026-11-17-gruenschnitt-kompostieranlage-am-26-november-geschlossen/) | Facility hours only. No collection changes. |
| 09 | 2026-12-01 | [Schließtage des Kommunalen Servicebetriebes Koblenz vom 24.12.2026 bis 02.01.2027](https://servicebetrieb.koblenz.de/presse/2026-12-02-schliesstage-verwaltung-und-aussenanlagen-weihnachten-bis-02-1-2028/) | Facility hours only. No collection changes. |
| 10 | 2026-12-10 | [Verteilung der Broschüre "Entsorgung mit Service: Infos & Termine 2027" gestartet](https://servicebetrieb.koblenz.de/presse/2026-12-11-verteilung-des-abfallratgebers-2027-gestartet/) | Guide distribution agrees with the existing calendar and rules. |
| 11 | 2026-12-15 | [Weihnachtsfeiertage verursachen Vor-verlegung der Biotonnen-Leerung](https://servicebetrieb.koblenz.de/presse/2026-12-15-vorverlegung-mo-fr-reviere-der-leerung-der-biotonnen-wegen-weihnachten/) | Accept all five Christmas movements. Keep the two-bin eligibility guard (F1). |
| 12 | 2026-12-19 | [Spätere Leerung der Restabfallgefäße in den Freitags-Revieren wegen Neujahr](https://servicebetrieb.koblenz.de/presse/2026-12-18-nachverlegung-der-leerung-der-restabfallgefaesse-in-den-freitag-revieren-wegen-neujahr/) | Accept the existing Friday residual-waste move from 1 to 2 January 2027. Monday is unaffected. |

**07 — Horchheim.** On 21 November 2026, 08:00–10:00, the mobile hazardous-waste and
small-electronics stop moved from the sports ground on Emser Straße to Mendelssohn-Park.
The calendar retained the original location. This one-day exception has expired.
**Backlog only:** evaluate temporary collection-location overrides separately.

**11 — Christmas.** For the confirmed two-bin profile, 21–25 December bio collections
moved to 19, 21, 22, 23 and 24 December respectively. Where a brown bin could not be
installed, the notice mentions residual waste. It provides no complete alternative
schedule. Keep calculated dates and reminders off for unsupported or unconfirmed
profiles. Official events remain independent.

Only household declaration revision 2 carries the new review metadata. Dates, parity,
transcriptions, eligibility and calendar declarations are unchanged. Follow the
[notice review procedure](../deployment/source-refresh.md#notice-review) for new or
changed evidence, including backdated announcements.

## Scope

### Phase 2 — implemented

- Source editions in the domain, one per ISO week-year, replacing the single rule set.
- Calculation selects by week-year, never infers an edition from a neighbour, looks replacements up
  across editions by nominal date, and withholds a nominal date two editions describe differently.
- Per-edition verification with **block-scoped** extraction of one year's parity claim; fail closed per
  edition for a missing, duplicated or half-stated year.
- Per-edition withholding, reported as an explicit withheld period instead of a global verdict.
- Manual redirect following, re-validating scheme, host, pathname, hop count, loops, media type, size
  and one shared deadline on every hop; `cid` stripped for comparison.
- 2026 and 2027 transcribed and served simultaneously; municipality values stay in provider data.
- Integration through domain, API, api-client, schedule-format, web and extension, preserving every
  existing setting, opt-in, weekday, district, language, appearance, calculated label and disclosure.

### Phase 3 — approved at revision 8

- Every service area is one identity with one official ICS edition per published calendar
  (`calendar-2026`, `calendar-2027`); 34 areas × 2 = 68 editions, every one read on 2026-12-20.
- Only the editions that could speak about a range are read (declared period ± 31 days), plus the
  editions deciding an entry that touches it, concurrently (at most four), each failing on its own.
- Generic reconciliation over an in-process accepted ledger per area (revision 2): each entry's leading
  statements ordered only by revision, disputes withheld as `invalid`, per-edition revision high-water
  marks, cancellations that survive omission, omissions withheld until a statement resolves them,
  bodies checked against their edition, redirects pinned to the approved path, every day decided from
  one synchronous view before any date filter. See ADR 0008, "Official calendars are concurrent
  editions" and "Authority, evidence and eligibility are three different things".
- Horchheimer Höhe is available (its 2026 file is `ics-horch.-hoehe.ics`; label alias recorded);
  Pfaffendorfer Höhe's three midnight `Gelber Sack` entries are reviewed all-day entries.
- API: envelope validity, `coverage=complete|partial`, `meta.periods`; v1 default stays strict and
  is verified against the frozen AR-009 validators.
- Web and extension request partial coverage, initially present the first read run of days, name every other
  period before the schedule (DE/EN/UK/RU), and no longer claim "nothing further published" for days
  that were not read. Reminders name every collection due on a morning, once each.

#### Revision 1 (2026-12-21), after REQUEST_CHANGES

| Finding | Correction |
| --- | --- |
| 1 Critical — a combined reminder applied the curbside instruction to drop-off categories | Notifications are built from actions grouped by method, window and place; each action names its own categories; the disclosure names only calculated bins |
| 2 A complete-looking file erased collections; cancellations were resurrected | Accepted state per edition: omissions withheld, high-water revisions, persistent cancellations, `edition-mismatch`, `redirect-off-path` |
| 3 Reconciliation depended on the requested range | Lineage resolved across all accepted editions before filtering; neighbouring editions read within the spillover margin |
| 4 A late response overwrote a newer cancellation in the extension | `meta.editions` evidence; the extension cache replaces only a superseded entry; refresh state stored once, inside the refresh |
| 5 Floating timestamps matched the reviewed exception on a UTC host | Temporal values read from the property text; only explicit UTC date-times; `DURATION`, `RDATE`, `EXDATE`, `RECURRENCE-ID` refused |
| 6 The web said "no collections" while showing a calculated one | Page heading and live region derived from official and calculated collections together, in four languages |

Minor: `freshness` is cross-checked against `meta.periods` in the api-client; the `coverage=partial`
description names its `422` and the new `invalid` meaning.

#### Revision 2 (2026-12-22), after REQUEST_CHANGES on revision 1

The closure review found one root cause behind six blockers: each layer took authority from whatever it
held — a file's array order, a retained snapshot, a timer, the last response to arrive, a decision made
before an await. Revision 2 separates authority (an ordered per-area ledger), evidence (each edition's
current retrieval), and eligibility (display and notification), end to end. See ADR 0008, "Authority,
evidence and eligibility are three different things".

| Blocker | Correction |
| --- | --- |
| A — a drop-off-only category could still receive a curbside instruction | `meta.coverage.collectionModes` declares every type's modes; refused at the API schema, the api-client, the stored entry and, last, the reminder; an unstatable drop-off is left out alone instead of silencing the morning |
| B — an unordered cancellation and confirmation were decided by array order | Leading statements ordered only by `SEQUENCE`, then `LAST-MODIFIED` stated on both sides; anything else is a dispute, `invalid`; repeated `UID`/`STATUS`/`SEQUENCE`/`LAST-MODIFIED`/`SUMMARY`/`LOCATION` refuse the edition |
| C — an omission expired into "nothing scheduled"; a superseded date survived | Omission stays `invalid` until a statement resolves it; no timer; every day an entry touches takes the freshness of its deciding editions |
| D — equal or incomparable evidence let the last response win | `orderSchedules`: replace, keep, or store the consensus of agreeing days; a losing response is never returned as live; legacy entries evicted, settings untouched |
| E — a reminder decided before awaiting delivered a superseded decision | The decision — official due set, settings, shown-check, `notifications.create`, record — runs in one hold of the cache; a refused notification is not recorded |
| F — the Pfaffendorfer Höhe exception matched without its place | Reviewed entries pin the exact `LOCATION`; missing, blank, qualified, other-case, other-area or repeated `LOCATION` is refused in UTC, Berlin and New York |

These guarantees describe local mode. Phase 4 adds the durable authority below.

#### Revision 3 (2026-12-22), after REQUEST_CHANGES on revision 2

The closure review of revision 2 found that a layer still lost something when two values agreed or a
write failed, and still checked eligibility one await before the act. Revision 3 states nine invariants
(I1–I9 in ADR 0008, "Revision 3 of Phase 3") and enforces each at every boundary it names. Every finding
was first reproduced by a repository test failing on revision 2.

| Finding | Correction |
| --- | --- |
| 1 Blocker — a drop-off-only category could still be told to go out at the kerb | A trusted collection policy in the domain (`collection-policy.ts`): hazardous waste and small electronics only at a drop-off, whatever a response declares; calculated household bins are residual and bio only (parity rules refuse anything else at the domain, the api-client and the API schema); enforced by the route before serialization, the extension's stored payload, the reminder per event before grouping, and the web's response invariants |
| 1b — a contradictory appointment could direct someone to the wrong day or site | Shared appointment check: window in the source zone, starting on the event's source-local date, ordered at full precision, non-blank place; exact duplicate ids collapse, conflicting ones are refused (route, stored payload) or both dropped (reminder) — never chosen by order |
| 2 — a cancellation disappeared when two agreeing statements had incomparable revisions | Ledger witnesses merge only at the same revision with the same content; the entry is settled only when every witness agrees (`settledOf`) |
| 3 — an empty cache intersection kept a disputed positive | `decideEntry`: equal or crossed evidence records every disagreeing shared day as a dispute at the evidence join; a disputed day is presented `invalid` and lifted only by strictly newer evidence for that day |
| 4 — storage errors returned a known loser as live or exposed a withdrawn fallback | Decisions storage refuses are kept as in-memory fences and answered from; a failed read with no fence fails closed; a refused write is a failure to the caller, never live data |
| 5 — a durable withdrawal before submission was ignored | A per-area withdrawal epoch, advanced synchronously by the invalidation and compared immediately before `notifications.create` |
| 6 — an alarm for disabled reminders still notified | `remindersEnabled` ends the run at the start and is part of the final check |
| 7 — two alarms both submitted when recording failed | The morning is accepted in memory before creation, forgotten if creation is refused, recorded best effort and retried |
| 8 — a neighbouring failure decided the API error | The status comes from the requested days only: `unavailable` (503) before `invalid` (502) before not published (422) |

Also: ADR 0008 named the HTTP field `meta.evidence`; it is `meta.editions`. The extension's WXT env
test now writes its `.env.production` fixture outside the package, so the Turbo hash the
`turbo-env` test reads no longer moves while a build is in flight (closure review, parallel gate).

Preserved and re-verified: the three Pfaffendorfer Höhe exceptions; 34 areas and 68 editions; the
December 2026 / January 2027 continuity; complete and partial semantics; independent valid reminders;
the empty-state fixes in four languages; the frozen AR-009 contract; Phase 2 household behaviour and
provenance, including the six Neuendorf Monday cases; fingerprints and the review dates (2026-09-23);
the approved source pins. The only public contract change is narrower: `WeekParityRule.even`/`odd`
accept `residual` and `bio` only, which every published rule already satisfies.

#### Revision 4 (2026-12-22)

The closure review of revision 3 closed findings 1, 1b, 2, 6, 7 and 8 and reproduced the rest with real
answers of one API process delivered to the built extension in disposable Chromium profiles. Every
finding was first reproduced by a repository test failing on revision 3 with an assertion
(`background/consistency.test.ts`: 33 of 39 cases fail on revision 3, all pass now; the six that pass on
both are controls), and the reviewer's own browser and fake-browser drivers were replayed against both
trees. The consistency model is described in ADR 0008, "Revision 4 of Phase 3".

| Finding | Correction |
| --- | --- |
| 3 / A — two valid answers of one API process revived a cancelled collection, in one order | The cache keeps a claim per day (version 2) and decides every answer day by day before projecting it (`mergeAnswer`, `projectEntry`); an answer older than everything recorded adds nothing; revision 3 entries are converted, not evicted |
| 4 / B — a refused read returned the known loser; a refused write was delivered live | An unreadable withdrawal marker is `unknown`, never permission; an answer that cannot be decided is kept pending and its key quarantined; a refused persist writes an `unpersisted` marker a restarted worker obeys; a refused write is reported as `withheld` (ADR 0008 I7) |
| 5 / C — a withdrawn area still produced a calculated instruction | The withdrawal epoch is captured before the settings read; the area's withdrawal status (`withdrawn`, `unknown`) withholds every instruction, household bins included, until a fresh answer is stored durably |
| D — the popup kept presenting the day the worker had just disputed | The typed failure `withheld` with its periods, ranked above any restore; a localized notice and a retry in four languages |
| E — a gap hid independent later collections during an outage | Claims outside the first window are kept; the reminder restores its one target day; the popup projects onto today's range |
| F — one notification combined two mornings, or said "tomorrow" after midnight | One target date from the official calendar's zone; household rules in another zone dropped; a run that crosses midnight is evaluated once more for the new date |
| G — an area switch erased a recorded morning | Mornings recorded per area in one bounded list; the legacy key still written and honoured |

Changed test expectations, each annotated where it changed: a withdrawn key's next answer now lifts
the withdrawal once stored (was: stays withheld), and a refused cache write now fails the caller with
`withheld` (was: delivered live); tests reading the stored entry follow its version 2 shape.

Not changed: the API, its contract and the web app; the frozen AR-009 files. Preserved and re-verified
as listed for revision 3.

#### Revision 5 (2026-12-22)

The closure review of revision 4 returned four blockers, each ending in a real Chromium notification. Each was
reproduced first by a repository test failing on revision 4 with an assertion
(`background/reconciliation.test.ts`: 20 of 38 cases fail on revision 4, all pass now; 18 pass on both and are
controls), and the reviewer's browser drivers were replayed against both trees: the four wrong submissions occur on
revision 4 and none on revision 5, with the legitimate ones intact. The architectural reassessment, the model and the
rejected alternatives are in ADR 0008, "Revision 5 of Phase 3".

| Blocker | Correction |
| --- | --- |
| 1 — a protected cancellation was released by an unrelated answer | A refused write records the decision's retrieval vectors in the marker; after a restart they supersede what disk holds; the marker is cleared only by a durable entry that holds those vectors or newer ones |
| 2 — the older of two answers after one withdrawal became the new history | One store owns cache and markers under one hold; withdrawals have generations; the first durable answer starts the new history and every later one is joined with it |
| 3 — agreement between incomparable answers manufactured authority | No evidence join: witnesses form an antichain, a day is presented only when every remaining witness states the same; disagreement persists until a superseding witness |
| 4 — a collection moved twice was announced at every date | A newer retrieval supersedes everything an older one said, on every day; days only an older one spoke for wait for a covering answer |

Replaced, not extended: `mergeAnswer`, per-day claims, evidence joins, fences, pending answers, `unpersisted`
tokens and the gateway's own withdrawal set are gone; `schedule-knowledge.ts` (pure model) and the single store in
`schedule-cache.ts` replace them. Cache entry version 3; released and revision 3 entries convert, revision 4's
unreleased version 2 is dropped. Changed test expectations are listed with their justification in the revision 5
report. Not changed: the API, its contract, the web app, the frozen AR-009 files.

#### Revision 6 (2026-12-23)

The closure review of revision 5 returned seven major findings. Each was reproduced on revision 5 before any change:
by a repository test that fails there with an assertion (`background/closure-v5.test.ts`: 12 of 16 rows fail on
revision 5; the 4 that pass there are a live control and three boundary rows — 8 witnesses, 9 without the last, and
the second withdrawal one millisecond later), and in a disposable Chromium against the built extension, where every
incorrect reminder and the missed one occur on revision 5 and none on revision 6, with every positive control
announced. The architectural reassessment (A, B and C), the model and the rejected alternatives are in ADR 0008,
"Revision 6 of Phase 3".

| Finding | Correction |
| --- | --- |
| 1 — a failed comparison relaxed a refused cancellation's protection | Per-area record and guard; a refused decision is kept in the guard as stated and joined back, never replaced; reads retried once |
| 2 — a refused contradiction at an equal retrieval stayed presentable after a restart | The guard holds the contradiction itself, so the restarted worker disputes the day |
| 3 — one transient marker-read error left a cancellation volatile | A refused guard read is retried; persistently refused, the record still receives the decision behind its barrier |
| 4 — a February correction was vetoed by a calendar that cannot affect the day | API `meta.basis` (additive): each day's calendars; supersession and blocking are per claim over its basis |
| 5 — forgetting beyond the witness bound presented a superseded day | Compaction into an opaque witness that blocks and supersedes nothing; expiry keeps vectors; tested at 8, 9, 10 and 12 |
| 6 — one occurrence id stated on two days was presented on both | Any identity stated differently disputes every day it appears on |
| 7 — a second withdrawal at the recovery's instant counted as recovered | Random withdrawal identities, written blind to both items; a record is current only behind its guard's withdrawal |

Also corrected: the ADR's revision 5 migration claim (released entries were dropped, not converted; revision 6 drops
them deliberately and removes the released maps); a clock that ran ahead could make equal fresh answers expire at
once; the November case (an answer that also read the next calendar) is preserved by a witness-level supersession
rule; a recovery whose record write was refused is recovered from the guard after a restart. A cross-cutting matrix
(7 scenarios × 12 storage-fault rows, expectations from an independent ledger reference) asserts exact outcomes for
every single-boundary fault and states the total-failure limit. Changed: the API (`meta.basis`), the generated
contract, `@abfall-radar/data-providers`, the api-client (optional `basis`, validated), and the extension store.
Not changed: the web app's behaviour, the frozen AR-009 files. Changed test expectations are listed with their
justification in `~/Downloads/AbfallRadar-AR-010-phase3-review-fixes-v6-2026-12-23.md`.

#### Revision 7 (2026-12-23)

The independent closure review reproduced six additional unsafe cases in Chromium.
The replacement rules in [ADR 0008](../decisions/0008-source-editions-and-refresh.md#phase-3-revision-8)
take precedence over the historical implementations above.

| Case | Expected observable behaviour |
| --- | --- |
| A · Cross-edition correction | A narrow December or February answer supersedes November when the area snapshot advances. A covering read confirms the independent paper collection. |
| B · Failed guard reads | A stored post-withdrawal cancellation still wins over an older answer in this worker and after restart. |
| C · Split withdrawal | Restoring just 29 December never restores the earlier guard's 21 December or 7 January. |
| D · Concurrent withdrawal | A held recovery cannot repopulate pending answers or clear the newer withdrawal, on success or failure. |
| E · Both reads refused | Refuse presentation and persist a local quarantine with ordering evidence wherever a write succeeds. |
| F · Linked dates | A dispute about one occurrence vetoes both dates through folding, expiry and restart. Strictly stronger evidence restores availability. |

The initial inclusive window remains today through today + 90 calendar days. Both surfaces
offer another 90 days per activation until the declared horizon, with loading, retry,
completion and named gaps in German, English, Ukrainian and Russian. A new covering read
replaces the preceding view. No manual year switch, extra scheduled job or change to
household approval is required. The initial year boundary, additional pages, movements,
interruptions, failures and positive controls are exercised in `collection-events.rollover.test.ts`,
`closure-v6.test.ts`, `schedule-knowledge.test.ts` and `schedule-uncovered.test.tsx`.
The original revision 5 reproductions remain in `closure-v5.test.ts`.

#### Revision 8 (2026-12-23)

Claude Code closed A–F and reproduced two failures after API restart. Recovery now
uses the actual daily dependencies and retains source revision vetoes. See
[ADR 0008](../decisions/0008-source-editions-and-refresh.md#phase-3-revision-8).

- G — a missing historical file cannot silence independently confirmed February
  dates. Retain cancellation and movement protection across worker restarts and
  failed writes. See `closure-v7.test.ts`, `schedule-knowledge.test.ts`,
  `official-schedule.test.ts` and `collection-events.rollover.test.ts`.
- W — a covering expansion survives a smaller snapshot. Keep the existing view
  on a used-clock regression and suppress older source publications. See
  `schedule-uncovered.test.tsx` and `source-revisions.test.ts`.

### Phase 4 — durable storage implemented locally, pending independent review

- PostgreSQL stores immutable area and household publications and append-only observations.
  The API uses a restricted reader. The manual writer uses the same provider reconciliation,
  rechecks the planning generation under a database lock and publishes atomically.
- Revision 1 addresses D1 through migration 002 and reviewed, monotonic activation per scope.
  Preserve the 001 rows, distinguish current eligibility from revision history and fence older
  writers. Roll back only to a compatible 002 reader. A definition change alone cannot verify a file.
- D2 isolates the manual commands by scope and reports totals. CI requires the real PostgreSQL
  suite separately from the ordinary offline checks. The release, upgrade and batch regressions
  live under `apps/api/scripts/postgres/`. Liveness remains separate from Phase 6 readiness.
- Observation V is covered by the February 12 → 14 replay in
  `apps/api/scripts/test-postgres.ts`. Run `pnpm sources:test` against its private cluster
  to exercise failure, interruption, recovery, compatible reads and role restrictions.
- Durable reads expose optional version and check metadata. Alarms revalidate a positive
  durable hit and never extend the full-check deadline by reading a stale result.
- See [ADR 0008](../decisions/0008-source-editions-and-refresh.md#phase-4-durable-source-storage)
  and the [operational runbook](../deployment/source-storage.md). Pilot configuration remains
  local. The UI observations L and N remain deferred.

### Phase 5 — scheduled refresh, independently reviewed

- A disabled-by-default Actions workflow invokes the due-only CLI on the trusted default
  branch. Phase 6 supersedes the original four-hour interval.
  Annual discovery uses Berlin calendar days, including all of December regardless of
  acceptance, and accelerates for an unknown or short continuous horizon in any area.
- The provider reads the actual paged listings, rule and guide indexes, transition notice
  and press. Known declarations use the existing publishers. New locations, formats and
  human evidence require review. The 2026-12-23 check found December articles including
  Christmas and New Year changes. The owner resolved those candidates on 2026-12-29.
- Migration 003 adds discovery and trigger history. See [ADR 0008](../decisions/0008-source-editions-and-refresh.md#phase-5-scheduled-refresh)
  and the [operational runbook](../deployment/source-refresh.md). No credentials, persistent
  service or hosted run were configured. The Render pilot stays local.
- `pnpm sources:test` exercises the real PostgreSQL lifecycle, multiple trigger opportunities,
  HTTP 304 with changed children, rollover, recovery and a second provider fixture.
  The CI job continues to require this suite. Phase 4 O1–O3 are covered by release digest
  assertions, status exit 2 and preflight history checks. O5 requires the release procedure
  for material changes.

### Phase 6 — owner decisions pending independent implementation review

- Twelve UTC opportunities per day protect the six-hour household limit. The due-only runner
  separates household, calendar, admission and civil-day checks. Configuration remains off.
- Follow the press archive and bounded continuations. Keep unresolved items visible across
  disappearance. Successful advisory checks no longer fail the job. See the [runbook](../deployment/source-refresh.md).
- New annual bindings require evidence and reviewed serials. Same-location corrections
  remain automatic. Synthetic 2028/29 fixtures exercise late listing and correction.
- `/ready` checks durable serving separately from `/health`. Explicit bounded maintenance
  protects authority, reviews, verification history at transitions and replay fences.
- Both clients explain unverified periods. Narrow event rows give the label the full width
  at high zoom. Calculated dates, countdowns and alarms require a local two-bin answer and
  a confirmed weekday for the selection. Existing weekdays survive the upgrade unconfirmed
  for bin availability. The worker enforces this even before the first popup visit.
- The municipal navigation tile opens only the exact archive. Check the listing date and
  slug and verify individual decisions against the full content digest. Equivalent title separators preserve the same
  binding tests. Keep the two-hour opportunities and cap local backoff at 90 minutes.
- Protect database reads by batching waiting scopes before dispatch. Confirm immutable
  heads through SQL, separate service contention from upstream failures, and verify
  200 synchronized four-request reminder sequences against disposable PostgreSQL.
  Recheck an eligibility gain and retry transient API failures once before committing
  the morning. Show the confirmation prompt near the popup schedule and name the
  actual edit action on the web. Keep press decisions stable across index navigation.
  Advisory-only counters can age out independently of review evidence. Rehearse the
  [pilot prerequisites](../deployment/source-refresh.md#pilot-requirements) before activation.
- F3 follows the approved Revision 2 commit. Slice cold reads, confirm resident
  publication fingerprints after idle periods and bound the whole operation.
  Rehearse the [capacity check](../deployment/source-storage.md#pre-exposure-capacity-check)
  on authorized isolated infrastructure before exposure.
- Before any activation, obtain independent review, observe hosted CI including PostgreSQL
  (O4), check for new pending items and rehearse the [release sequence](../deployment/render-runbook.md#durable-release-sequence).
  No deployment, hosted configuration change, extension publication or scheduling activation here.

## Non-goals

- Extracting dates from the published images. They remain maintained transcriptions.
- Extrapolating any rule into a year the operator has not published.
- Advancing `announcementsReviewedThrough` automatically. Downloading is not reading.
- Weakening the generic normalization contract for `pfaffendorfer-hoehe` (see Risks).

## Acceptance criteria

- [x] 2026 verifies while 2027 is published beside it, and vice versa.
- [x] The 2026 claim digest still equals the value pinned in AR-007.
- [x] Each edition's three checks run against its own documents, and withholding is per edition.
- [x] The engine selects by ISO week-year and produces nothing for a week-year it has no edition for.
- [x] A replacement published by one edition applies to a date another edition governs.
- [x] A nominal date two editions describe differently is withheld, not resolved by precedence.
- [x] ISO 2026-W53 is served; the two bins alternate across the W53 → W01 transition.
- [x] No duplicate or lost collections where two editions meet.
- [x] Redirects are followed only to the identical document on an approved host over HTTPS.
- [x] Every existing setting, opt-in and disclosure survives, in all four languages.
- [x] `announcementsReviewedThrough` changes only by owner decision. Report the earliest applicable date.
- [x] Durable storage, atomic publication and revision history exercised locally through the API.
- [x] Independent Phase 4 closure review.
- [x] Local scheduled refresh implementation and verification — Phase 5.
- [x] Independent Phase 5 closure review.
- [x] Independent Phase 6 Revision 2 closure review for the local commit.
- [x] Independent F3 follow-up review.
- [ ] Independent review of the implementation of the twelve owner decisions.
- [ ] Authorized hosted verification and cutover.

### Added by the independent review of Phase 2 (2026-12-18)

- [x] A nominal date is produced only where a parity rule **and** an authoritative replacement table
      both reach it. New Year's Day is never served as an ordinary collection because the arriving
      table is missing, changed, or ambiguous.
- [x] A collection names the parity edition, the authoritative table(s) and the publisher of any
      applied replacement; it is never `verified` while one of those is not.
- [x] Withheld periods lie inside the requested range and never run backwards.
- [x] Coverage is reported as intervals, so a hole between editions is a hole rather than a claim.
- [x] Exactly one edition per ISO week-year and per identity, rejected at the domain, HTTP and
      worker-message boundaries; the calculation withholds a contested week-year and never resolves it
      by array order.
- [x] A year's section must offer exactly one table document, and a claim inside an HTML comment,
      script or stylesheet is not a claim.
- [x] The v1 response still validates against the **frozen AR-009 validator**, carrying a deprecated
      single-edition projection narrowed to the window that edition alone supports.
- [x] The popup links the published table behind each applicable edition, and both surfaces name the
      days a period is withheld or uncovered, in all four languages.

## Responsive and accessibility requirements

- [x] 320 px layout usable without horizontal page scrolling (web, verified in-browser).
- [x] Tablet (768 px) and desktop (1280 px) verified.
- [x] Extension popup at 380 px verified with no horizontal overflow.
- [x] Keyboard and focus traversal of the per-edition source links, on both surfaces, covered by
      component tests driving real `Tab` traversal. Not re-verified in a live browser in the review-fix
      pass; the markup is unchanged from the approved AR-007 anchor.

## Verification

```bash
pnpm check
```

Completed on 2026-12-17:

- `pnpm format:check`, `pnpm typecheck` (8/8), `pnpm test` (3015 passing), `pnpm build`,
  `pnpm verify:web-build-output-task`, `pnpm sync:brand-icons:check`.
- `pnpm generate:contract`, with the drift test passing.
- The repository's own verification run against the **live** official sources: both editions report
  `table`, `parityRule` and `tableLink` all `verified`.
- A local API on `:3100` serving both editions, validated against the client contract.
- The web application and a **disposable** extension build, each driven in an isolated browser profile
  against that API and the live sources.

`pnpm lint` reports three pre-existing `noUnusedImports` **warnings** in `apps/web` test files, present
on `main` at `20a1b89` and unrelated to this task. They are warnings, not errors: the command exits 0.
They are left untouched.

### Added by the independent closure review of revision 1 (2026-12-18)

- [x] For one set of editions, one weekday and one verification state, a narrow range produces exactly
      what a containing range produces filtered by actual collection date. Asserted day by day over the
      whole published corpus, for all seven weekdays, and over adjacent ranges joined.
- [x] A collection displaced onto a day outside its own edition's coverage is served to a single-day
      request, and therefore to a reminder.
- [x] An uncovered period is placed against the **whole** published record, so a request lying wholly
      inside a hole is never described as the publication horizon. Both surfaces word it per period, in
      all four locales.
- [x] The compatibility projection is judged by what the **frozen AR-009 calculator** computes, not by
      what the frozen validator parses. An old client's output may be narrower and may never contain a
      date or bin the updated calculation withholds — asserted for every weekday across eight source
      states.
- [x] The projection respects every edition with authority over its days: a `changed` or disagreeing
      neighbour truncates the window, an unavailable one makes it `unverified`, rows are clipped to it.
- [x] The edition invariants are one shared implementation, applied at the API response boundary as
      well as in every schema that parses rules. Ambiguous provider data answers `502
      UPSTREAM_SOURCE_INVALID` before anything is selected or serialized, identically in any order.
- [x] Non-rendered subtrees — `hidden`, `aria-hidden="true"`, `<template>`, plus comments, scripts and
      styles — are excluded from parity and link evidence, hidden ancestors included, while an adjacent
      visible year stays verified.

### Added by the independent closure review of revision 2 (2026-12-18)

- [x] The compatibility guarantee is stated and proved over the **notification** an installed AR-009
      client creates, through the frozen validator, the frozen calculator and the frozen
      `showReminder` from `20a1b89` down to `browser.notifications.create`.
- [x] Legacy replacement rows are selected by **nominal date alone**. Absence of a row is a positive
      statement to the old calculator, so dropping a row whose landing crossed the window asserted an
      ordinary collection the operator had moved — and sent a notification for it.
- [x] The projection fails closed where the updated client refuses to act: editions disagreeing about
      the operator's time zone omit it entirely.
- [x] A table that contradicts itself — one nominal date, two different replacements — is refused. An
      identical restatement is not a conflict. Applied by the domain schema, the HTTP client and the
      worker contract alike.
- [x] The API route validates the provider's whole result through the domain schema, so no editions at
      all answers `502` rather than `500`.
- [x] `<template>` is masked by the subtree walk, not a tag pair, so a nested one cannot leave an
      outer claim readable; `hidden` is read as the enumerated attribute it is, so `hidden="false"`
      hides; an element's own inline `display:none` is a hiding marker.
- [x] A horizon notice names the end of the whole published record, not the end of its first
      contiguous run. An uncovered period that receives a displaced collection says so instead of
      denying it. Both surfaces, all four locales.

### Added by the independent closure review of revision 3 (2026-12-18)

- [x] The source page is read by a **declared HTML parser** (`parse5`, a direct production dependency
      of `@abfall-radar/data-providers`) rather than by a hand-written tokenizer. A hiding marker that
      follows a quoted attribute value containing `>` is read, and the word `hidden` inside a tooltip
      no longer withdraws a published section. Generic document reading is separated from
      Koblenz-specific extraction; the superseded tokenizer, maskers and subtree walk are removed.
- [x] The same eligibility rules govern a section's parity claim **and** the documents it references,
      so a hidden reference is not a reference the page offers.
- [x] An inline hiding declaration is read through CSS comments, including an unterminated one.
- [x] The parser stays on the Node/provider side and appears in no browser or extension bundle,
      asserted by the import-graph guard and confirmed against the built artefacts.
- [x] A collection displaced **past the end of the published record** is no longer contradicted by the
      horizon sentence. Publication coverage and a displaced arrival beyond it are placed in one shared
      answer, so neither client re-derives the branch. Both surfaces, all four locales, verified in a
      real browser and a disposable MV3 profile.

### Added by the independent closure review of revision 4 (2026-12-19)

- [x] A year's evidence is attributed to the element whose **own** words state it, so a visible claim
      made directly in a containing section is read alongside the one nested inside it instead of being
      discarded. Two contradictory visible claims for one year fail that year closed wherever on the
      page they sit — sibling, parent, or a distant ancestor — and the result depends on no traversal
      order, nesting depth, first or last match, or smallest containing element.
- [x] Neutral layout markup carries no evidence: wrapping, unwrapping and reordering containers cannot
      change a verification result.
- [x] Annual isolation is preserved. Two adjacent editions with different legitimate parity
      assignments, nested or not, stay independent, and no claim is merged across regions to complete
      another.
- [x] A region that names a year while asserting nothing further is a lead-in, not an incomplete
      claim, so unrelated prose mentioning a year no longer withdraws a healthy publication.
- [x] The `hidden` enumeration is matched as the HTML enumeration defines it — case-insensitively and
      untrimmed — so a whitespace-padded `until-found` is the hidden state, as browsers report it.
- [x] The source decision is asserted at the HTTP boundary as well as in the provider: the genuine
      route, driven from controlled HTML, withholds the contradicted year from both the current
      response and the v1 projection the installed client reads, and serves its neighbour unchanged.

### Added by the independent closure review of revision 5 (2026-12-19)

- [x] A publication is read from the document's **order**, not from the shape of its tree. An
      introductory statement and the rule it introduces are one publication whether the operator writes
      them in one paragraph, in adjacent paragraphs, under a heading, or separated by layout wrappers or
      formatting elements.
- [x] A year **mentioned** in prose is not a year **announced**: it opens no publication, creates no
      claim, and cannot withdraw that year's independently valid publication elsewhere on the page.
      *(Held for mid-sentence mentions only; a trailing `gilt für YYYY:` or a sentence ending on a year
      still opened a publication. Corrected in revision 7.)*
- [x] Evidence about the rule that is *present but unreadable* is incomplete evidence, not absent
      evidence. A parity statement the transcription cannot parse withholds the year instead of being
      passed over as prose, which is how a rewritten rule was previously ignored.
- [x] The year a claim belongs to comes from the publication it continues, never from a number near it,
      and a publication's assertions are no longer copied to every year its block happens to name.
- [x] A bare year in a `nav`, `footer`, `header` or `aside` is a navigation label and announces no
      publication, so page chrome cannot withdraw an edition.
- [ ] ~~A document reference is read only from the run that opens a publication or one stating part of
      its rule.~~ **Superseded in revision 7**: the narrow rule let a replacement table published in a
      paragraph of its own leave the superseded table verified. Documents are now attributed by the
      year they name, or else by the publication they sit in.
- [x] The generic document layer holds no municipal vocabulary, waste type, calendar constant or
      municipality identifier: it answers what the document states, in order, and the publication
      grammar lives entirely in the provider.
- [x] Both defects are proved absent end to end — provider, production route, current household
      calculation, the frozen AR-009 projection, and actual execution of both the current and the frozen
      reminder — with the healthy positive controls still notifying identically. *(For the two exact
      shapes reported; the revision 6 review found four further shapes of the same class.)*

### Added by the independent closure review of revision 6 (2026-12-19)

- [x] The document layer reports what a reader sees: inline formatting adds nothing, so formatting,
      optional breaks, soft hyphens and zero-width spaces inside a word leave one word; `<br>` is a line
      break; a block boundary ends a run; no-break spaces are spaces. The same text interpretation
      applies to supporting and contradictory evidence.
- [x] References are **typed and positioned**: only hyperlinks (`a[href]`, `area[href]`) and embedded
      documents (`img`, `iframe`, `embed`, `object`) are references. A `title`, `data-*` value, widget
      configuration, `<link>`, comment, script, style, anchor without `href` or hidden anchor never
      satisfies the link check. A written-out address is a mention: it never satisfies the check, and
      a written-out different table contradicts it.
- [x] A replacement table published anywhere in the page's flow or sidebar that names the year — the
      next paragraph, a download component, a later section — withdraws the superseded table's
      verification. An archive link to a previous year's table does not, nor does an equivalent
      duplicate of the pinned table.
- [x] An opener is a line that **begins** with the introductory statement; a year named on a line that
      carries no parity evidence has no effect, including `gilt für 2027:` mid-sentence and a sentence
      ending on a year. A neighbouring year's valid publication is never withdrawn by one.
      *(Revision 8: a section boundary is now exactly the introducing line or a year divider, and a line
      naming a year counts against it only if it carries the relevance vocabulary; the cases above still
      withdraw nothing.)*
- [x] A rule line states the rule and nothing else: any other word on a line carrying parity evidence,
      and any parity vocabulary a readable statement does not account for, withholds the year.
- [x] ~~Evidence the grammar recognises but cannot attribute to one year — a rule line naming another
      year, a rule introduced by an unrecognised colon-terminated annual line, an opener naming two
      years, a document naming two years, a rule or yearless table before every opener — withholds every
      year it could concern rather than being ignored.~~ **Superseded in revision 8**: evidence is
      attributed to the years it names or that introduce it, so a rule introduced for 2027 inside the
      2026 section withholds 2027 and leaves 2026's intact publication verified. Content that names two
      edition years, or stands before every section, still withholds every year it could concern.
- [x] Equivalent evidence is recognised: a restated half, a publication repeated with or without its
      link, a table linked twice, under two fingerprints~~, or both linked and embedded~~.
      *(Revision 8: an embedded image is a reference of another kind than the approved link, and the
      operator publishes its tables as images, so embedding the table withholds the year for review.)*
- [x] A semantic regression corpus over the operator's real section structure covers every
      independently demonstrated failure since revision 3 and the controlled transformations of the
      source contract; 50 of its 112 cases fail on revision 6.
- [x] All four defects are proved absent end to end against the real pinned table bytes — provider,
      production route, both clients' parsing, both calculations, and actual execution of the current
      and frozen reminders — with the healthy, official-ICS and Berlin-midnight controls unchanged.

### Added by the independent closure review of revision 7 (2026-12-19)

- [x] Verification compares each year's section with the **publication a person approved** — its
      introducing line, both rule halves, the table link and its other sentences, exactly as printed —
      instead of recognising statements with a grammar. Revision 7's grammar is removed.
- [x] Unrecognised content cannot pass: anything inside a year's publication, or in its blocks, that is
      not approved text withholds that year, whatever its wording (C1, C2). A cancellation behind a
      link, on the next line or around the rule line, and a replacement table in a nested block, a card,
      an article's `footer` or `header`, or introduced by a sentence, all withhold 2026.
- [x] Unrelated content does not withdraw a year (C3): content naming only other years (archives),
      notes about other waste streams, and undated content in an aside or the site's chrome leave both
      editions verified. A note naming a year withholds it only when it carries the relevance
      vocabulary.
- [x] A rule introduced for a year in other words ("Ab 2027 gilt folgende Regelung", "Korrektur für
      2027") is attributed to that year; references resolve against the document's `<base>`.
- [x] The approved publication is pinned by `publicationDigest`, recomputable from the source file.
      The two digests were recorded from the publication already verified in AR-007/AR-010; the
      independent revision 8 closure review recomputed both and found them suitable as reference
      evidence. No existing pin was replaced or weakened, and nothing at runtime adopts what the page
      says.
- [x] Non-link metadata still never satisfies the link check (C4).
- [x] An acceptance corpus of 173 cases, each classified (unchanged, equivalent formatting, unrelated
      surrounding content, changed evidence, conflicting, incomplete, ambiguous) with an independent
      expectation, is committed in `household-corpus.test.ts` beside the 113-case operator-structure
      corpus; it includes every revision 3–7 counterexample, and 55 of its cases — all 32 revision 7
      findings among them — fail on revision 7. Unavailable sources are asserted separately. Ten
      operator-corpus expectations changed with the contract, each with its reason beside the case.
- [x] Proved end to end against the real pinned table bytes and the reviewer's captured page: the
      production route, both clients' parsing and calculation, and execution of the current and frozen
      reminders, with healthy, official-ICS and Berlin-midnight controls.

### Added by the independent closure review of revision 8 (2026-12-19)

- [x] Verification is publication-local: every introducing line opens one publication candidate, each
      candidate's evidence is what it prints itself, and a year's rule is stated only when every
      candidate opened for it states the introduction and both halves completely. Two separately
      opened, incomplete publications never combine; a complete one beside a reopened partial one is
      withheld; one introduction followed by ordinary continuation paragraphs, and equivalent repeated
      complete publications, still verify. The removed revision 7 assertion is restored.
- [x] Inside a publication's span and blocks, everything unapproved in the page's flow counts against its
      year **before** any year, date, address or vocabulary is considered. A cancellation naming a
      comparison year, a replacement in a dated upload directory, and a cancellation with its full date
      at the end of the publication's paragraph all withhold that year alone.
- [x] Document identity and current authority are distinct. Content the page labels *Archiv* is neutral
      both ways: it never supplies the table, and a retired file there never withdraws a current
      publication. Retirement wording never supplies positive evidence. The table link is the year's
      evidence, offered by current content; an unlabelled competing file still withholds the year.
- [x] A year mention alone changes no attribution: only a line that can introduce a household statement
      — not a download entry, not explicitly about another stream — introduces what follows it, so
      "Der neue Sperrmüllkalender gilt für 2027" never charges an approved 2026 line to 2027. Genuine
      corrections naming a year still count against it.
- [x] The revision 9 acceptance corpus (77 cases in `household-corpus.test.ts`, invariants A–I, combined
      cases, and self-check probes) has expectations written before any run; 27 of its cases and the
      observed-digest test fail on revision 8. Ten earlier expectations changed: a neutral note
      **inside** the 2026 publication now withholds 2026 (never 2027), each marked `v9` with its reason.
- [x] The production route is exercised permanently by the API source suite for every finding, with the
      projection the installed AR-009 client reads (17 of its cases fail on revision 8); the reviewer's
      exact transformations of the operator capture were also run through the real route and the actual
      current and frozen reminders.
- [x] The observed digest a future refresh compares carries each unaccounted reference's kind and
      identity (the review's non-blocking follow-up).

### Added by the independent closure review of revision 9 (2026-12-20)

- [x] An unknown qualification in the annual flow remains accountable after the last approved line.
      Exercise both adjacent withdrawals, mixed notices, full dates, comparison years, replacement
      downloads and independent stream controls.
- [x] Historical scope precedes publication matching. Check nested headings, entries qualified on
      either side of the link, sole historical copies and independent live copies in both orders.
- [x] Each substantive publication supplies its own introduction and both halves, including when
      formatting joins an introduction to its first half. Only a current annual table can be shared.
- [x] A URL year cannot introduce a continuation. Check visible dates, unrelated links, correction
      headings, ordinary line breaks and punctuation, including unaffected neighbouring editions.
- [x] Fix the test provider's clock explicitly and close each API test app. Exercise the projection
      change on December 26 and across Berlin New Year without changing production time semantics.

Codex took the implementation role for revision 10 at the user's request. The source contract and
trade-offs are in proposed ADR 0008. Two revision 9 archive expectations changed because an opening
inside an archive cannot revoke its enclosing heading. The same fixtures remain, with explicit peer
and scope-exit controls. Verification and handoff are in
`~/Downloads/AbfallRadar-AR-010-phase2-review-fixes-v10-2026-12-20.md`.
Phase 2 awaits separate independent review.

### Revision 11 after independent review of revision 10, 2026-12-20

- [x] Attribute retirement to the identified document. Check repeated offers, historical sections,
      nested notices and replacements in either order in the same entry.
- [x] Require independent subject evidence for other streams. Keep mixed notices accountable and
      treat German dates with or without a year consistently.
- [x] Exercise the source route and both reminder clients, including the moved December 19 Bio
      collection, regular Rest collection, Berlin midnight and independent paper collections.

Codex implemented this revision at the user's request. The handoff for independent review is
`~/Downloads/AbfallRadar-AR-010-phase2-review-fixes-v11-2026-12-20.md`. ADR 0008 remains proposed.

### Review-fix pass, 2026-12-18

The independent review returned `REQUEST_CHANGES` with five major and two minor findings. All seven
were addressed in revision 1; the report is
`~/Downloads/AbfallRadar-AR-010-phase2-review-fixes-v1-2026-12-18.md`.

The independent **closure** review of revision 1 then returned `REQUEST_CHANGES` again: findings A and
F2 closed, five partially closed. Those five are addressed in revision 2, reported in
`~/Downloads/AbfallRadar-AR-010-phase2-review-fixes-v2-2026-12-18.md`.

The closure review of revision 2 returned `REQUEST_CHANGES` once more: B closed for the calculation,
three major findings and one minor one partially closed. Those four are addressed in revision 3,
reported in `~/Downloads/AbfallRadar-AR-010-phase2-review-fixes-v3-2026-12-18.md`.

The closure review of revision 3 closed five of the seven original findings and left exactly two: C
(major — valid quoted attributes concealing explicit hiding markers) and F1 (minor — a displaced
collection beyond the final coverage horizon still receiving a contradictory notice). Both are
addressed in revision 4, reported in
`~/Downloads/AbfallRadar-AR-010-phase2-review-fixes-v4-2026-12-18.md`.

The closure review of revision 4 closed six of the seven original findings and left exactly one: C
(major — the new section selection discarded a contradictory visible claim made in a containing
section, which the reviewer carried through the production route into a false `Morgen: Biotonne`
notification). It is addressed in revision 5, reported in
`~/Downloads/AbfallRadar-AR-010-phase2-review-fixes-v5-2026-12-19.md`.

The closure review of revision 5 closed six of the seven original findings and left C partially closed,
in two manifestations the reviewer identified as one architectural fault — incorrect attribution of
textual evidence to annual publications. Separating a contradictory annual heading from its rule into
ordinary paragraphs restored the unsupported `Morgen: Biotonne` notification in both the current and the
legacy client; unrelated prose naming a neighbouring year withdrew that year's valid publication and
silenced its reminders. Rather than patch the ownership rule a third time, revision 6 replaces it: the
document is read as an ordered sequence of content runs, and the provider attributes those runs to
annual publications under a documented grammar. Reported in
`~/Downloads/AbfallRadar-AR-010-phase2-review-fixes-v6-2026-12-19.md`.

The closure review of revision 6 again closed six of the seven original findings and left C open with
four source-admission defects: a separately published replacement table left the superseded table
verified; inline formatting concealed a contradictory rule; an unrelated year reference withdrew a valid
neighbouring publication; and non-link metadata satisfied the table check. Three of the four sent an
unsupported notification from both clients. Each defect was a piece of information the reader discarded
before the grammar could use it — word continuity, line structure, reference position, reference kind —
so revision 7 replaces the verification model rather than extending the grammar: a generic reader that
keeps those, a provider grammar that extracts typed, positioned evidence into annual scopes and
reconciles it conservatively, and the existing pinned digests as the attestation step. Reported in
`~/Downloads/AbfallRadar-AR-010-phase2-review-fixes-v7-2026-12-19.md`.

The closure review of revision 7 closed C4 and left C1, C2 and C3 partially closed: replacement and
cancellation evidence the grammar did not recognise still verified a superseded 2026 publication, and
unrelated notes and archives still withdrew valid publications. All three share one cause — a grammar
decides relevance by what it recognises — so revision 8 stops recognising: each year's section is
compared with the publication a person approved, and anything there the approval does not account for
withholds the year. Approval of the wording (`publicationDigest`, new, awaiting review) and of the rule
(the AR-007 parity digest, unchanged) are separate pins. Reported in
`~/Downloads/AbfallRadar-AR-010-phase2-review-fixes-v8-2026-12-19.md`. Phase 2 is **not** self-approved
and returns to the independent reviewer.

The closure review of revision 8 validated both publication digests and left C1, C2 and C3 partially
closed, through four defects that share one cause: evidence was gathered **by year** before any single
publication's identity, extent and completeness were established. Revision 9 reads the page publication
by publication — candidates opened by the operator's introducing line, evidence owned by the candidate
that prints it, each candidate complete on its own, everything inside a candidate accounted for before
any exemption, archive content without current authority, and a year mention unable to reassign
anything — and reconciles per year only after that. Reported in
`~/Downloads/AbfallRadar-AR-010-phase2-review-fixes-v9-2026-12-19.md`. Phase 2 is **not** self-approved.

Revision 9 verification record:

- the live official sources: both editions still report all three checks `verified` under the
  publication-local reading (revision 9), both published table images are byte-identical to their pinned
  digests, four captures differing only in session and script configuration read identically, and
  `announcementsReviewedThrough` is still `2026-09-23`;
- the independent calendar oracle: **725** collections across all seven weekdays over
  2026-01-01 … 2027-12-26, identical to the transcription read from the two published images;
- the six confirmed Koblenz → Neuendorf → Monday reference dates, unchanged.

## Risks and decisions

- **A legacy single-edition projection now lives in the v1 response**, and will until the AR-009
  clients are retired. It is deprecated, documented in ADR 0008, and proved against both the frozen
  AR-009 validator (`apps/api/src/contract/baseline/`) and the frozen AR-009 calculator **and reminder**
  (`apps/extension/src/compat/`, three files taken verbatim from `20a1b89`). Deployment order is API
  first, then clients. Its window can be narrower than any one edition's own, because a neighbouring
  table that changed, became unavailable or disagrees truncates it — so a legacy client can lose days a
  current client keeps, and a collection whose landing falls past the window is lost rather than moved.
  That is the intended trade and the reason the projection is deprecated rather than maintained.
- **The additive v1 contract was re-examined and kept** rather than replaced by a versioned or opt-in
  representation, or by answering every legacy read as unavailable. The reasoning is in ADR 0008: the
  repeated corrections were one recurring inversion rather than a fault of the contract, a new version
  would relocate the same safe-window question instead of removing it, and refusing to project would
  discard a verified year of correct dates for installed clients.
- **The visibility policy for annual sections is deliberately not a rendering.** An element's own
  inline `display:none` is a marker, because no selector outranks an inline declaration. A hiding
  rule from a **stylesheet or a class**, and anything else needing the cascade, stays outside the
  policy; a section hidden that way would still attest its table. Establishing it needs a browser the
  backend does not have and should not acquire. Recorded in ADR 0008 as the boundary of the policy
  rather than as an oversight.
- **`parse5` is a production dependency of `@abfall-radar/data-providers`**, owned by that package and
  declared through the workspace catalog at `8.0.1` — the version the lockfile already carried as a
  `jsdom` transitive, so no new artefact entered the dependency graph. It replaces a hand-written
  tokenizer whose faults were in deciding where an attribute ends, which is parsing rather than
  matching. MIT, pure TypeScript, its own types, one dependency (`entities`, already present), no
  native build, and it executes nothing it reads and issues no request. It stays behind the `./node`
  subpath and is absent from every browser and extension bundle. Rationale and the rejected
  alternatives (`jsdom`, `htmlparser2`) are in ADR 0008. The maintenance cost is one more direct
  dependency to track for advisories, against a class of defect that three review rounds showed
  patterns could not close.
- **Adding the dependency deduplicated `postcss` in the lockfile.** Re-resolution collapsed a stale
  `postcss@8.5.22` — recorded for `vite` — onto the `8.5.28` the workspace already declares for
  `apps/web`, removing it and `nanoid@3.3.16`. Reproduced in isolation with and without the catalog
  entry: any dependency addition triggers it. It is a dedupe toward an already-declared version, not an
  upgrade, and the web production build and artefact audit were re-run after it.
- **A safe suffix beyond an unsafe day is given up.** One interval is all the legacy contract has, so
  the window is truncated at the earliest unsafe day even when a healthy run follows it. The reviewer
  recorded this as an availability observation rather than a defect; narrowing is permitted and
  correctness comes first.
- **The 2027 edition cannot yet be displayed.** Resolved in Phase 3: validity is the envelope of the
  2026 and 2027 calendar editions, so both applications reach January 2027 (verified in-browser and
  through the real extension reminder).
- **December data.** 31 of 32 manifested areas publish official collections through 31.12.2026, while
  every 2027 calendar begins 2027-01-02 or later. Phase 3 must add rather than replace.
- **`pfaffendorfer-hoehe` fails `timing-mode-mismatch` in both 2026 and 2027** — two `Gelber Sack`
  entries published as timed midnight events. A pre-existing live defect. The generic contract was
  **not** weakened; it is deferred to the official ICS phase, and one area's failure does not affect
  any other. Resolved in Phase 3 by three pinned `reviewedAllDayEntries`, corroborated by the printed
  guides for both years (18.12.26, 10.12.27, 31.12.27).
- **Persistent storage must precede scheduled production refresh.** PostgreSQL is approved as the
  target, a free Neon pilot preferred; nothing is provisioned.
- **`downloadItems.json` pagination remains undetermined** — it returns 8 of 34 and ignores every
  paging parameter tried. Treated as corroboration, never as a dependency. Determined in Phase 3: the
  operator's own script also sends `pagedBlockID`; with it both listings page to 34 items. Phase 5 uses
  it to validate catalogue discovery and first admission. API reads remain independent.
