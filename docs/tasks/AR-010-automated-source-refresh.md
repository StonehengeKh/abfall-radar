# AR-010: Automated source refresh and year rollover

- Status: **Phase 2 implemented, revision 11 awaiting independent review**. Phases 3–6 not started,
  not merged, not deployed,
  extension not published.
- Revision 11 owner: Codex (implementation), separate independent review pending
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

## Announcements reviewed since 2026-09-23

Reviewed as **information for the owner**, not as a review performed on the owner's behalf.
`announcementsReviewedThrough` stays at `2026-09-23` in both editions.

| Date | Item | Household bins affected |
| --- | --- | --- |
| 17.11.2026 | Grünschnitt-Kompostieranlage am 26. November 2026 geschlossen | No — facility hours |
| 11.11.2026 | Horchheim: mobile Sammlung Elektro-Kleinteile/Schadstoffe am 21.11.2026 in den Mendelssohn-Park verlegt | No — relocates an official ICS event |
| 06.11.2026 | 24 leuchtende „Türchen" am Rathausdach | No |
| 29.10.2026 | Was Asphalt mit Schusswesten gemeinsam hat | No |
| 26.10.2026 | Wertstoffhof schließt früher am 27./28. Oktober | No — facility hours |
| 22.10.2026 | Den Garten fit machen für den Winter (Grünschnittabfuhren ab November 2026) | No — Grünschnitt is in the official ICS |
| 21.10.2026 | Schadstoffsammelstelle schließt am 29. Oktober früher | No — facility hours |
| 08.10.2026 | Internationaler Tag der Reparatur am 17. Oktober 2026 | No |

**Needs explicit human confirmation.** As of 2026-12-17 the index carries **no December item at all** and
**no Weihnachten/Neujahr displacement notice**. In 2026 such notices preceded their holiday by one to two
weeks (Rosenmontag 16.02 announced 09.02; Karfreitag announced 20.03; Pfingstmontag 25.05 announced
18.05), so one for the week of 21.12.2026 would be expected by now. Its absence is **not** evidence that
the annual table's Weihnachten I row has changed, and the row is transcribed and verified; but the owner
should confirm against `…/presse/` before the week begins, and the December window in ADR 0008 exists
for exactly this.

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

### Phases 3–6 — not started

3. Concurrent official ICS editions per area, and reconciliation with existing collections.
4. PostgreSQL, revision history, rollback, and API reads from storage.
5. Configurable automated refresh, scheduled by GitHub Actions, including the December window.
6. End-to-end verification and deployment readiness.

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
- [x] `announcementsReviewedThrough` unchanged, and the earliest value is the one reported.
- [ ] Scheduled refresh, durable storage and revision history — Phases 4 and 5.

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
- **The 2027 edition cannot yet be displayed.** Both applications clamp the shown window to the official
  manifest's validity, which ends `2026-12-31`. The 2027 edition is served, checked and calculated
  correctly, and is covered by tests, but no surface can reach it until Phase 3 integrates the 2027
  calendars. Verified in-browser.
- **December data.** 31 of 32 manifested areas publish official collections through 31.12.2026, while
  every 2027 calendar begins 2027-01-02 or later. Phase 3 must add rather than replace.
- **`pfaffendorfer-hoehe` fails `timing-mode-mismatch` in both 2026 and 2027** — two `Gelber Sack`
  entries published as timed midnight events. A pre-existing live defect. The generic contract was
  **not** weakened; it is deferred to the official ICS phase, and one area's failure does not affect
  any other.
- **Persistent storage must precede scheduled production refresh.** PostgreSQL is approved as the
  target, a free Neon pilot preferred; nothing is provisioned.
- **`downloadItems.json` pagination remains undetermined** — it returns 8 of 34 and ignores every
  paging parameter tried. Treated as corroboration, never as a dependency.
