# ADR 0008: Source editions, and automated refresh across a year boundary

- Status: **Proposed**
- Date: 2026-12-17
- Task: [AR-010](../tasks/AR-010-automated-source-refresh.md)
- Relates to: [ADR 0007](0007-calculated-household-collections.md) (calculated household collections),
  [ADR 0003](0003-official-schedule-ingestion.md) (official ingestion),
  [ADR 0002](0002-shared-http-api.md) (the API contract)

For scheduling see [Phase 5](#phase-5-scheduled-refresh).
For durable authority see [Phase 4](#phase-4-durable-source-storage).
For local mode and client reconciliation see [Phase 3 revision 8](#phase-3-revision-8).
Earlier revision descriptions record the decisions at the time. The revision 8 rules
supersede their client ordering, recovery, visibility and request-size assumptions.

## Context

ADR 0007 treated a municipality's published rules as **one** document set: one parity sentence, one
holiday table, one coverage window, one `verification`. That held for exactly as long as the operator
published one year at a time.

On 2026-12-09 the Koblenz operator published 2027 beside 2026. Three things followed, and each is a
different kind of problem:

1. **A sound year was withheld because another year appeared.** The `parityRule` check matched the
   parity sentence across the whole page. With two sections present it found six facts where three were
   recorded, reported `changed`, and the product withheld *every* household date — including all of
   2026, about which nothing had changed. A correct publication by the operator took the feature down.
2. **The next year's rule is not the current year's rule.** 2026 is a 53-week ISO year, so ISO 2026-W53
   and ISO 2027-W01 are consecutive **odd** weeks. The operator inverted the 2027 parity to keep the two
   bins alternating, and said so on its own "Neues für 2027" page. Any system that extrapolates a parity
   rule into the following year produces plausible, confidently wrong dates for twelve months.
3. **Nothing refreshes without a person.** Every source is read on demand, in process, with no durable
   record. A new publication is noticed only if somebody opens the page, and what was read yesterday
   cannot be compared with what is read today.

A fourth fact shapes the design rather than the defect: **31 of 32 manifested Koblenz areas publish
official collections through 31.12.2026, while every 2027 calendar begins on 2027-01-02 or later.** An
update that replaced an area's events with whatever the newest file contains would silently delete two
weeks of verified December dates.

## Decision

### A source is a series of editions, not a document

A provider's rules are modelled as a list of **editions**, each keyed by the **ISO week-year** it
governs and carrying its own coverage window, parity rule, replacement rows, source URLs, revision,
review date, checks and `verification`.

```
HouseholdCollectionRules
  providerId, cityId, checkedAt
  editions[]
    editionId, weekYear,
    coverage{from,to}, replacementAuthority{from,to},
    parity{even,odd}, replacements[], source{…}, revision,
    announcementsReviewedThrough, checks{…}, verification
```

**The week-year, not the calendar year, is the key.** A collection on Friday 2027-01-01 belongs to ISO
2026-W53 and is governed by the 2026 edition. Selecting by calendar year would apply the inverted 2027
parity to it.

Four rules follow, and each exists because of a way the data has actually behaved:

- **An edition is never inferred from a neighbour.** A date whose week-year has no edition produces no
  collection, even when it falls inside another edition's coverage window. Coverage is not authority.
- **Exactly one edition per ISO week-year, with a unique identity — refused where rules *leave* the
  system as well as where they enter it.** Two editions claiming one week-year is the malformation
  nothing notices: both validate, both verify, and the bin on screen is whichever the calculation
  reached first, so the order a store returned its rows in would decide what somebody puts outside. An
  append-only revision series is exactly what produces two rows for one year.

  The invariant is **one implementation**, applied by the domain schema, the HTTP client, the worker
  message contract and the API route that serializes a provider's result. The route matters most and
  was missed longest: a provider result reaches it without passing through any schema, so an ambiguous
  set serialized as a well-formed `200` whose deprecated parity rule was whichever edition the
  projection reached first — and the installed client that reads only the projection could not see the
  contradiction at all. Ambiguous provider data is an unusable official source in exactly the sense the
  API contract already documents, refused before an edition is selected, a projection is built or a
  body is serialized. Editions are serialized in a canonical order, so two permutations of one record
  produce one response.

  The calculation also refuses defensively: it withholds a contested week-year rather than resolving
  it, and keys the evidence an answer rests on by an edition's whole identity rather than by its id, so
  two editions sharing an id cannot collapse into one and let a verified survivor speak for an
  unverified dependency.

  What the route validates is the provider's **whole result**, through the domain's own schema, rather
  than a chosen subset of the semantic rules. A structurally impossible result — no editions at all —
  used to answer `500`, which says the fault is ours when the data is the provider's.
- **One answer per nominal date within one table, which is a different rule from the one below.** Two
  editions describing a day differently is a contradiction between documents: the record really is in
  that state, and the calculation discloses it by withholding that day. One table contradicting
  *itself* leaves nothing to withhold against and no basis for choosing — this calculation reads the
  first matching row and the installed AR-009 client reads the last, so one response put two different
  dates on two screens and reversing the array swapped them. A row restated identically is a
  restatement, not a conflict, and stays accepted.
- **A replacement belongs to the edition that published it, not to the one that governs its date.** The
  operator prints the New Year row in the *arriving* year's table while the date it moves still sits in
  the outgoing week-year. Replacements are therefore looked up across all editions, by nominal date.
- **A nominal date that two editions describe differently is withheld**, not resolved by precedence.
  Two editions restating one row identically is agreement; disagreeing is an unresolved contradiction in
  the official record, and guessing which is current is exactly the failure this ADR exists to prevent.

### A date needs two published statements, and they are tracked apart

An edition carries **two** ranges, and conflating them is how a public holiday becomes an ordinary
collection day:

- `coverage` — the nominal dates this edition's **parity rule** governs;
- `replacementAuthority` — the nominal dates this edition's **table** is the complete statement for.

Inside `replacementAuthority`, a date with no row is a date the operator collects normally. Outside it,
the same absence means nothing at all.

They genuinely differ at the year boundary, and the operator's own publishing habit is why. The 2026
table opens with the Neujahr week of **2025/26** and closes with Weihnachten on 26.12.2026; the week of
28.12.2026 is described in the **2027** table. So the 2026 edition governs the bins in ISO 2026-W53
while the 2027 table is the only document that says whether those days move — and it says that Friday
01.01.2027 moves to the Saturday.

A nominal date therefore produces a collection only where **both** statements exist. Where either is
missing the day is reported as uncovered, not calculated. Two consequences fall out of this directly:

- without the 2027 table, the 2026 edition's horizon is 2026-12-26 — exactly the boundary AR-007 served
  before that table was published, recovered rather than asserted;
- a changed 2027 table withholds the straddling week without touching earlier December, whose dates the
  2026 table does account for.

Overlap is legitimate where two published tables describe the same days — both show 26.12.2026 — and
they are then required to agree.

### The answer does not depend on the size of the question

For one set of editions, one confirmed weekday and one verification state, a narrow range produces
**exactly** what a containing range produces, filtered by the date each collection actually happens on.
This is an invariant of the calculation, not a property of a particular fixture.

It has to be stated, because the obvious implementation breaks it. Scoping the nominal search to the
part of a requested range the evidence covers makes a collection the operator moved *into* that range
visible to a wide query and invisible to a one-day one — and a one-day query is the shape a reminder
asks, so the date would appear on the schedule and never produce a reminder. The stages are therefore
kept apart:

1. generate nominal dates over the **requested** range widened by the largest displacement the
   published tables themselves contain — bounded by the data, never by a fixed offset or a city;
2. resolve each nominal date's own evidence: the parity edition for its week-year, and every table
   with authority over it;
3. apply the single agreed replacement;
4. decide verification and provenance from the editions those dates actually needed;
5. only then filter by **actual** date against the requested range.

A nominal date outside the requested range can therefore contribute a collection inside it, and a
nominal date inside it whose collection moved out does not appear. Neither depends on what else the
request happens to overlap.

### Coverage is stated as intervals, and each gap knows where it sits

A requested range is answered with the sub-intervals that are covered and the sub-intervals that are
not, rather than with one span. A hole between two published editions is a real answer, and a single
span across it would report "covered" for a period nothing describes while the later edition's dates sit
on screen. `coveredThrough` remains the end of the **contiguous** run from the earliest covered day.

Each uncovered interval carries **where it sits in the whole published record** — before everything
published, between two published periods, or past everything published — judged against all the
evidence rather than against the part this request overlaps. Only the last of the three may be
described as a horizon. Deriving that from the request's own covered intervals made it vacuously true
whenever nothing was covered, so a reader looking entirely inside a hole was told the operator had
published nothing further while the operator had. A range can contain a hole *and* a horizon, so the
judgement is per interval and never one verdict for the answer.

Two further facts belong to the coverage model rather than to the surfaces, because both surfaces were
getting them wrong in the same way:

- **The horizon is the end of the record, not the end of its first contiguous run.** `coveredThrough`
  answers the second question by contract and stops at the first hole, so with a 2026 edition and a
  2028 one it still names December 2026. A horizon sentence built from it told a reader nothing was
  published beyond a date whose successors were on screen beside it. `publishedThrough` — the last day
  any edition covers — is what that sentence takes; `coveredThrough` keeps its own meaning.
- **An uncovered interval can still receive a collection.** The operator moves a date out of a week it
  publishes into one it does not, and the arrival is as published as any other. "No dates are
  calculated for that period" is then disproved by the date beside it, so each interval records whether
  a published collection lands inside it.

#### Publication coverage and a displaced arrival beyond it are different facts

Both are true of the same interval, and neither may be dropped to resolve the other. Complete calendar
coverage stops at the last **nominal** day the record publishes, and one date moved past that does not
extend it. The arrival is a verified collection on a real date, and no wording may deny it.

They were originally asked in sequence — first "horizon or gap?", then "does anything land here?" —
and both clients took the horizon branch before reaching the second question. An interval past the end
of the record that received a moved collection therefore got the plain horizon sentence, "the operator
has not published holiday changes beyond that yet", printed on the same screen as the date it had moved
to. Exactly the contradiction the per-interval model exists to prevent, reintroduced one level up.

So the interval is placed **once**, from both facts together, by one shared function returning the kind
of notice to show: horizon, horizon-with-arrivals, gap, or gap-with-arrivals. It also absorbs the
"nothing is published at all" case, where there is no date to put in a horizon sentence and the
interval describes its own days instead. A surface maps that answer to a sentence and derives nothing.
That is what keeps the two clients from disagreeing, and what stops the branch from being rebuilt
slightly differently the next time.

### Verification is per edition, and so is withholding

Each edition's three checks (`table`, `parityRule`, `tableLink`) run against **that** edition's
documents. The page is judged against **that year's own publication** — the section the operator
prints for the year, as described below — so one year's publication is a self-contained claim: its
year, both parity halves and its own table. Navigation, campaigns and a newly added year's publication
cannot change it.

A year is verified only while every publication the page opens for it still states, completely and on
its own, the text a person approved, and nothing unapproved bears on it (below). A rule stated twice
differently, by half, in two separately opened halves, or in words nobody approved makes the year
`changed`: fail closed, for that edition's scope alone.

`changed` now withholds **only that edition's period**, reported as an explicit withheld range the
surfaces explain. One year's failure never removes another year's dates. Scoping the extraction this way
reproduces the 2026 claim digest recorded in AR-007 byte for byte, so this restores the original
provenance rather than re-baselining it.

A verdict is computed over the editions the answer actually **rests on** — the parity rule behind every
covered day, plus, for each date produced or withheld, the table that authorised it. Not over every
edition a range happens to overlap. Two things follow, and they pull in opposite directions on purpose:

- a collection is never `verified` while any document it needed is not, so a date whose displacement
  came from an unverified table is served with that disclosure rather than as verified;
- a December window for a household whose weekday depends on no part of the arriving table is untouched
  when that table changes.

A September range is not reported as `changed` because a 2027 edition is broken. Withheld periods are
bounded by the days the withheld collection could have occupied, clipped to the requested range, so a
surface never shows a period that runs backwards or names days nobody asked about.

### A year's claim must be visible, and must offer one document

Usable evidence for a year is a section **a reader can see**, offering its approved document and no
other table for that year. The policy
for "can see" is deliberately narrow: only what a document says about itself without being rendered.
Masked before the page is scanned, with the whole subtree and therefore every descendant:

| Marker | Why it is not a published claim |
| --- | --- |
| `<!-- … -->` | A comment is not content. |
| `<script>`, `<style>` | Content of another type; a template string is not prose. |
| `<template>` | Inert by specification; never rendered anywhere. |
| `hidden` | The standard's own "not yet, or no longer, relevant". It is an **enumerated** attribute, not a boolean one: every value but `until-found` is the hidden state, `hidden="false"` included. `until-found` is excluded because a page search reveals it, and it is matched as the enumeration defines it — ASCII case-insensitively and **not** trimmed, so `hidden="Until-Found"` is the reveal-on-search state while `hidden=" until-found "` is not that keyword at all and falls to the invalid-value default, which hides. Chromium agrees on both. |
| `aria-hidden="true"` | Removed from the accessibility tree: deliberately not for a reader. |
| `style="display:none"`, `visibility:hidden`, `content-visibility:hidden` | An element's **own** inline declaration, which is the one hiding declaration establishable without the cascade: no selector outranks it, and `!important` here only strengthens it. |

Eligibility is applied by **not descending** into a subtree, so a marker on an ancestor excludes
everything under it however deeply, and the same rule governs both halves of a section's evidence: the
parity claim and the documents it references. A reference nobody is shown is not a reference the page
offers. `<template>` needs no rule of its own — the parser keeps its content in a separate fragment, so
inert content is unreachable whether or not it is nested. `noscript` is excluded on the same footing as
`<script>`: the parser runs with scripting enabled, which is what an ordinary visitor has, and in that
state a browser renders none of its content.

Deliberately **not** included: a hiding rule from a stylesheet, a class, or a zero-height or clipped
ancestor. Establishing those needs the cascade, and a check that guessed at it would fail open on
everything it missed. The production backend runs no browser and must not need one.

Hiding a withdrawn section, or parking next year's in a `<template>`, is ordinary site maintenance, and
either leaves a correct-looking historical claim in the markup. Treating a hidden *ancestor* as hiding
its subtree is what makes that catchable. An adjacent visible year is unaffected: one year's withdrawal
is not another year's problem.

#### The document is read by a declared HTML parser

`parse5` is a direct production dependency of `@abfall-radar/data-providers`, declared through the
workspace catalog at the version the lockfile already carried transitively. It replaces a hand-written
tokenizer.

The tokenizer had to go because its faults were not fixable by a better pattern. It bounded an opening
tag with `<tag[^>]*>`, and `[^>]` stops at the first `>` — including one **inside a quoted attribute
value**. In `<p title="Entsorgungstermine > 2026" hidden>` the tag was taken to end inside the title,
so the `hidden` after it was never read and a withdrawn section verified a table the page no longer
offered. The mirror-image fault came from testing the raw attribute text: `title="previous hidden
collection"` contains the word `hidden`, so a section the operator was still publishing was reported
withdrawn. Both are the same mistake. Deciding where an attribute ends *is* parsing, and each further
expression is one quoting shape away from the next counterexample.

Why `parse5` specifically: it is the WHATWG tokenizer the HTML specification defines, so quoting,
character references, raw-text elements, templates and comments stop being cases to enumerate; it is
MIT, pure TypeScript, ships its own types, and has one dependency of its own (`entities`, also already
in the lockfile); it has no native build step; and parsing is a pure function from a string to a tree —
it executes nothing it reads and issues no request. `jsdom` was rejected as a production dependency: it
brings a URL implementation, a CSS engine, a cookie jar and `undici`, all to answer questions this
policy explicitly does not ask. `htmlparser2` would work, but needs its own DOM layer beside it for the
containment questions, which is what `parse5` already provides.

Generic document reading lives in `src/node/html/document.ts` and knows nothing about any municipality,
year or kind of waste: parse a document, decide whether an element hides its subtree, and report the
shown content as an ordered sequence of runs — the words a reader sees, line by line, and the typed
references each run offers, positioned among them. The Koblenz-specific part — the sentence that opens
a year's publication, the parity wording, the table's name, what counts as ambiguous — stays in the
provider. The split exists because the faults were all in the first half; it is
not a provider framework, and nothing has been generalized beyond the two questions a source check
actually asks.

The parser stays on the Node side. The package root export is browser-resolved, and
`src/browser-boundary.test.ts` asserts both that the root barrel reaches only `@abfall-radar/domain` and
`date-fns`, and that `parse5` is genuinely reachable behind the `./node` subpath — so the first
assertion is guarding something rather than passing vacuously. The built web and extension bundles
contain no trace of it.

The cost is parse time: about 3.8 ms median to parse the real 143 KB schedule page and compare it with
both approved publications (p95 4.7 ms, revision 8) against about 1.4 ms for the tokenizer, both against
a 5,000 ms retrieval deadline that is itself dominated by the request. The reading is linear in lines
times nesting depth: a page at the 2 MiB size cap made of nothing but introducing lines (65,536 of them)
reads in about 0.4 s. Those are measurements on one machine, not a guarantee.

#### What a page states is compared with the publication a person approved

Eligibility says which content counts. It does not say which *year* a piece of content concerns, or
whether it changes anything. Getting those questions wrong is how pages with visible superseding
evidence were reported as verified in six successive revisions, and how valid publications were
withdrawn over unrelated prose in three of them.

##### Why the verification model was replaced again (revision 8)

Revisions 3 to 5 asked which **element** owned a claim. Revision 6 read the page as ordered runs and
attributed them with a grammar. Revision 7 kept more of what a reader sees — word continuity, lines,
typed and positioned references — and extracted typed evidence with a provider grammar. Its independent
review still found, on the operator's real page:

| Finding | Example | Consequence |
| --- | --- | --- |
| C1 — replacement evidence the grammar did not read | a replacement table whose label sat in a nested block or a card heading; one in an `article`'s own `footer` or `header`; one introduced by a sentence ("… werden durch diese Tabelle ersetzt: Download (PDF)") | 2026 verified beside its replacement; both clients sent `Morgen: Biotonne` |
| C2 — contradicting parity evidence the grammar did not read | `Abfuhr Braune Tonne <a>entfällt</a>`; `entfällt` on the next line; the rule line itself linked to a cancellation | the same |
| C3 — attribution of unrelated evidence | a two-year archive link, a note in an aside, `nav`, `header` or `footer`, "Der Grünschnittkalender 2027 erscheint in KW 48" | a valid neighbouring year withdrawn |
| also | an annual introduction in other words ("Ab 2027 gilt folgende Regelung", "Korrektur für 2027"); a `<base>` the reader ignored | false verification, or a year wrongly attributed |

They share one cause. A grammar decides what is **relevant** by what it can **recognise**; whatever it
does not recognise is discarded before the comparison, and a correction worded differently is exactly
what it does not recognise. Every extension moves that boundary and none removes it — which is why each
revision closed what it was shown and the next review found more of the same.

| Option | Assessment |
| --- | --- |
| **A. Extend the grammar** | Rejected. Each new rule closes one wording; the next unrecognised wording passes again. A grammar can only fail open on what it does not know. |
| **B. Canonical attestation of bounded annual evidence** | The core of the decision. A person approved each year's publication as the operator printed it; the page verifies a year only while it still publishes that text, and nothing unapproved bearing on it. What is unrecognised is no longer discarded: it is unaccounted for, which withholds the year. Hashing the whole page would be brittle to every session token and menu; hashing only the recognised subset would reproduce A's blind spot. Neither is done. |
| **C. Hybrid: bounded identification, canonical attestation, explicit semantic validation** | **Chosen**, as B with two explicit additions: the operator's own structure bounds each year's section (no prose interpretation), and the semantic claim the approved text makes is still checked against the parity digest pinned in AR-007, so approval of the wording and approval of the rule are separate pins. |

The decision adds no dependency, no NLP, no AI, no browser, no CSS engine and no plugin mechanism. It
replaces revision 7's grammar outright; the grammar, its claim extraction and its reconciliation are
removed.

##### Responsibilities

| Responsibility | Where it lives | What it decides |
| --- | --- | --- |
| Parsing | `parse5` | The WHATWG tree. |
| Eligible content | `src/node/html/document.ts` | Which subtrees a reader is shown at all (the hidden-content policy above). |
| Lines and references | `src/node/html/document.ts` | The lines a reader sees, in document order, each with its block, its ancestors and the typed references shown on it — label and target resolved against the document's base. |
| Publication identification | `koblenz/household-publications.ts` | The operator's section boundaries, which year's section each line is in, each publication the page opens and where it ends, and which content the page labels as archive. |
| Canonical representation | `koblenz/household-publications.ts` | Canonical tokens and references, and the approved publication as comparable units. |
| Comparison and accounting | `koblenz/household-publications.ts` | Which approved evidence each publication states itself, which current content offers each year's table, and which lines the approval does not account for, per year. |
| Annual reconciliation | `koblenz/household-publications.ts` | A year's reading from its publications: missing evidence if any of them is incomplete. |
| Attestation | `koblenz/household-verification.ts` | Each year's reading against its approved publication digest, the pinned parity digest and the pinned table. |

The generic module has no municipality, year, waste type, calendar constant or municipal vocabulary.

##### How a reader's lines are built

- A line ends at every `<br>` and every block boundary — where a browser starts a new line. Which of
  the two it was is not recorded: neither changes what the words say.
- Text nodes are joined **as written**. Inline formatting adds nothing, so formatting inside a word
  leaves one word and the space an author wrote is kept.
- Whitespace, including a no-break space, is one space; a line has no leading or trailing space.
  `<wbr>`, soft hyphens, zero-width spaces, word joiners and byte-order marks disappear. An image or a
  form control between two words keeps them apart. Character references are decoded.
- A reference is a hyperlink (`a[href]`, `area[href]`) or an embedded document (`img[src]`,
  `iframe[src]`, `embed[src]`, `object[data]`) — nothing else. It appears on every line its label is
  shown on, with its **complete** label, even when the label sits in a nested block; an image goes on
  the line it is shown in.
- A relative target is resolved against the **document's base URL**: the first `<base href>` in tree
  order, resolved against the page's address, or the page's address when there is none or it is
  invalid. Resolving against the page alone read `/downloads/…` under another host's base as the
  operator's own table.

##### Approved evidence

Each edition records, beside its transcription, its **publication** as a person approved it: the
introducing line, both halves of the rule, the holiday table's link label, and the section's other
published sentences, each exactly as printed — the operator's own spelling included (the 2027 section
says "Feiertage 202"). The introducing line and both halves must be stated by each publication opened
for the year (below); the table link must be offered for the year by current content.

The six **supplementary** sentences — the help line and the three lines it continues, the note that
other streams' dates already include the holidays, the telephone sentence, and the scope note
"(gelten nur für die Graue Tonne und die Braune Tonne)" — are approved text that may be **absent**: a
publication that drops one still verifies. Any change to one of them — a different number, a narrowed
scope, a corrected typo, an added word — is not approved text and needs review, like any other
unapproved line in that position. Correcting the 2027 intro's "Feiertage 202" in the separate intro
paragraph is outside the publication and is judged as content around it.

The approval is pinned like everything else: `publicationDigest` is the SHA-256 of
`canonicalPublication(source)` — the edition year, each unit's canonical tokens, and the table's
reference kind and document identity. A reviewer can recompute it from the source file; nothing in the
runtime computes a new one or adopts what the page says. The two digests were recorded in revision 8
from the publication the 2026 and 2027 editions had already been verified against — the page
fingerprinted in AR-007 and AR-010 — with the canonical text reproduced in the revision 8 report. The
independent revision 8 closure review recomputed both from its own extraction of three captures, with
its own canonicalization, and found them **suitable as reference evidence**; revision 10 preserves them
byte for byte. That assessment is of the pins alone: this ADR stays Proposed. The table digests, table
addresses, parity claims, parity digests and `announcementsReviewedThrough` are unchanged.

##### Canonicalization

Normalised, because a reader cannot tell the difference: letter case (German locale), whitespace, how
lines are divided among elements, inline formatting, invisible characters, the operator's `cid` query
parameter and a URL fragment, and relative versus absolute addresses for the same document.

Never normalised: punctuation (each mark is a token of its own), negation and every other word, waste
types, years, the label of a link, its kind, its document identity, and every other query parameter.
A line is approved only if its tokens are a concatenation of approved units **and** its references are
exactly those units' references. "Abfuhr Braune Tonne entfällt", a comma between two halves, an
embedded image of the table, or a link on a rule line are therefore not approved text.

##### Publication ownership and authority (revision 11)

Revisions 4–9 repeatedly used evidence matching to infer the limits of the evidence itself.
A shared ancestor could merge separate claims. A grammar could miss a correction. Year-wide
matching could assemble a complete rule from two partial ones. Even with candidates, a completed
match could end accountability too early. An annual introduction could reset an enclosing archive,
or a year in a URL could redirect the next line. Those decisions need different inputs.

The supported source is the operator's server-published schedule page. It uses annual headings,
household introductions, parity statements and labelled annual downloads. The normal callout is a
paragraph with breaks. The same units can occupy several blocks or share a line. An approved match
is a statement of **what** the publication says. Its authority and the text it must account for come
from the following independent rules.

1. **Separate historical sections from document notices.** An explicit historical heading governs
   subordinate content until a peer or higher heading in the same scope or exit from that scope.
   A dedicated section or article can also open with a separate archive title. An annual introduction
   cannot clear that context. A historical copy neither supplies evidence nor conflicts with a
   current copy. A heading withdrawing the annual table is a current statement.

   Within current material, a download qualifier belongs to one link. It can be in the caption,
   beside it, or on an adjacent line of the entry, including another cell of the same row. The
   separator carries no authority. Resolve the document against the approved table identities before
   reconciling copies. Retirement of the approved document counts against its year's table even if
   a different block still offers it. Retirement of a different document supplies no evidence.
   Neither case retires a wrapper, a neighbouring link or a nested paragraph. Mixed lines that
   cannot be separated stay accountable with all their references.
2. **Read the remaining main flow in order.** A year-only heading sets the annual context.
   An introduction sets it independently, so headings and CMS classes are optional. The next annual
   divider or introduction, or leaving the main landmark, bounds the previous publication. Generic
   wrappers never set that boundary. Each approved introduction in a line's unit sequence starts a
   fresh publication, including one immediately followed by a half. An edited introductory line
   can set context but supplies no approved text. Navigation, site headers and footers, and sidebars
   cannot print missing halves for the main flow. Article headers and footers are local content.
3. **Require a complete rule from every substantive publication.** An empty lead-in contributes no
   evidence. One printed half or a table suffices to make a candidate substantive. Each such candidate
   must state its own approved introduction, even rule and odd rule. Unmatched text is accounted
   separately even when no role matched. Repetitions never fill a different publication's gap.
   Only the table is shared. The operator publishes one holiday document for the year, covering both
   bins. Current content can offer it once for several complete copies. The exact annual label,
   hyperlink kind, resolved identity and independent byte pin prevent sharing a different document.
4. **Account for insertions and adjacent notices.** In the blocks carrying the rule and between
   its parts, an insertion in the flow counts against that publication even if it mentions a
   different year or subject. Intervening notices in asides also count. Once the approved text is
   complete, attached prose and documents in the annual flow still need an explanation. This includes
   an adjacent paragraph, an article's own aside and a qualification after a linked table. Unknown
   wording fails closed. The reader need not interpret whether “Die oben genannten Termine sind
   hinfällig.” is a cancellation. It is an unapproved statement in the schedule region.
5. **Keep attribution local.** Separate service information and the operator's introductory list of
   other streams can be independent. In adjacent material, mentioning another waste stream does
   not establish an exclusive subject. Only a self-contained notice can qualify, such as a
   collection calendar or a dated event with a single recognised subject and a complete predicate.
   This retains clearly separate paper notices. Mixed subjects, unexplained qualifications and
   additional statements stay accountable. This rule does not require recognising every name for
   household waste. The dots in a German day and month belong to the date, with or without a year.
   Only a full date can identify a year, and only for its own statement. A
   comparison year cannot erase the surrounding claim. A visible annual correction or introduction
   can govern a continuation, including one without a colon. An incidental year, an unfinished
   sentence and a URL cannot. A holiday filename may identify its own document. A directory name
   never scopes a claim. A competing document or change naming a year remains evidence even outside
   its main flow. Ambiguity counts against every plausible affected edition.

These rules retain the positive evidence approved in revision 8. Hashing a callout alone would miss
attached withdrawals. Hashing the entire page would couple independent years to every menu change.
Extending the cancellation vocabulary would still require predicting the next notice. The chosen
contract accepts harmless formatting, and deliberately risks withholding on unfamiliar adjacent
material. It requires no browser, new dependency or change to the generic HTML reader.

##### Annual reconciliation and the verification contract

A year's rule is stated only when **every** publication opened for it states it completely; one
incomplete publication leaves the year missing that evidence even beside a complete one, because the
page then publishes two different things for the year. Equivalent complete copies reconcile.

`parityRule` is `verified` only when that holds, the rule the approved halves state still produces the
pinned parity claim digest, the approved publication still matches its pinned digest, and nothing
unaccounted bears on the rule. `tableLink` is `verified` only when current content offers the approved
table link for the year, the approved publication matches its digest, and nothing unaccounted bears on
the table. Positive evidence is always required; the absence of anything unaccounted is never enough
on its own.

| What the page contains | Outcome |
| --- | --- |
| The approved publication, intact, and nothing unapproved about the year | `verified` |
| Approved text altered, a correction, cancellation or note added inside a publication, a new table, an image in the section | `changed`, for that year |
| Contradicting statements, a second publication incomplete or different, required evidence removed, hidden or only archived | `changed`, for that year |
| Content that could concern more than one year | `changed`, for every year it could concern |
| The source could not be read | `unverified` |

When authority cannot be established — an unlabelled competing file, a retirement word on the only
copy, an introduction followed by a rule for another year — the evidence concerned fails closed for the
years it could concern.

These are the existing public states; no API, schema or client change was needed. The provider's
internal reading — what is missing and what is unaccounted for, with the reason — is not exposed.

##### Other years and future publications

A separate annual section for an unapproved year cannot establish a current edition. Its presence
alone leaves approved neighbours usable. A change that also names an approved edition still counts
against it. Future editions require explicit human approval of their source evidence.

##### Changes that require a new approval

Anything in or around a year's publication that the approval does not account for withholds that year
until a person reviews it — including changes a reader would call harmless: joining the halves with
`und`, adding a comma, correcting the operator's typo inside the publication, embedding an image of the
table instead of linking it, adding any word to a rule line, or inserting any note — about another year,
another stream, or nothing at all — inside the publication or its paragraph. A new approval means a reviewed change
to `household-rules.ts`: new publication text, a recomputed `publicationDigest`, and, if the rule or the
table changed, a new transcription with its own digests — never an automatic adoption of the live page.

##### Future refresh

Each edition's reading carries an `observedDigest`: the number of publications opened for the year, the
required evidence missing, and every unaccounted line with the kind and identity of each document it
refers to, canonicalised — so two competing files that differ only in their address are two
observations. It is stable across session tokens, volatile identifiers and markup, and changes
whenever the evidence for that year changes. A future refresh should store it per edition with the
verification outcome, flag a change for human review, and never approve anything from it: nothing in
the runtime adopts a reading because it is new. Storing and comparing it is a Phase 3 concern; nothing
of it is implemented here.

##### Limits of the municipal source contract

The operator's own words identify an archive, a separate subject and an alternative introduction.
These conventions are bounded. The reader does not interpret arbitrary historical prose, infer
that a yearless link in an independent sidebar replaces a table, or attach every unscoped site
announcement to every schedule. A bare heading of equal rank can genuinely end an archive.
A redesigned page, a different editorial convention, or an unrecognised qualification inside
an otherwise independent component needs human review. Only this schedule page and the pinned
table documents participate. Separate announcements remain subject to the human review date.

False withdrawals are possible for additional main-flow material. Restore availability by checking
the operator's evidence and reviewing the contract or approval. Do not silently adopt new text,
infer collection dates from it, or move the human review date automatically.

### Fetching is bounded, and a redirect is a request to re-validate

The operator serves its documents behind a volatile `cid` fingerprint and answers a stale one with a
302 to a fresh one. Redirects are therefore followed **manually**, and every hop is validated as the
original request was: HTTPS only, an explicitly approved host, the **identical pathname**, a bounded hop
count, loop detection, one deadline spanning the whole chain, and media-type and size validation on the
final response. The existing restrictions are not relaxed for redirects; they are re-applied to each
hop. The comparison URL has its query and fragment stripped, so re-saving a document does not read as
replacing it.

### Refresh policy and source scope

Phase 4 implements persistence and manual refresh for registered editions. Automatic discovery
and scheduling remain planned work.

**Discovery is provider-specific.** Each provider declares how its editions are found — for Koblenz,
probing the per-area ICS path pattern for a candidate year and reading the schedule page's sections.
There is no generic crawler, because there is no generic municipal website.

**Refresh policy is configuration, not code.** A policy states how often each source kind is checked and
when that frequency changes. It carries one mandatory rule:

> **Every December, the official sources are checked daily — every year, and regardless of whether the
> next year's calendars have already been published successfully.**

A first successful publication is not the end of the December window. The operator amends what it has
published: it adds areas late, re-saves tables, and issues displacement notices for Weihnachten and
Neujahr after the annual table is already out. A policy that stopped checking on first success would
miss precisely the corrections that affect the dates people act on. The December window closes on a
date, never on an outcome.

**Storage is durable and append-only.** PostgreSQL (see AR-010 for the pilot decision), holding each
retrieved edition, its bytes' digest, its verification result, and the time of every check, as a
**revision series** rather than a current value. Any published state can be reconstructed, compared with
its predecessor, and rolled back to.

**An update is additive until proven authoritative.** A retrieved source is a statement about the scope
it covers and nothing else:

- A new file for 2027 says nothing about 2026 and never removes a 2026 collection.
- A partial response, a truncated body or a changed identity is a **failed read**, not an empty source.
- **Absence from a response is never evidence of cancellation.** A collection is removed only when a
  source that authoritatively covers that date says it is gone.
- Existing verified collections survive a failed, partial or unverifiable refresh.

**Scheduled execution is independent of user activity.** The refresh runs on a schedule (GitHub Actions
initially), writes to durable storage, and the API reads what was stored. Nobody's page visit is what
keeps the data current, and no visitor waits on a municipal server.

### v1 keeps a single-edition projection for clients that shipped before editions

AR-009 shipped an extension that reads `/v1/providers/:id/household-rules` and requires one `coverage`,
`parity`, `replacements`, `source`, `revision`, `announcementsReviewedThrough`, `checks` and
`verification` at the top level. Those copies are installed on people's machines and deploying this API
does not upgrade them. Serving `editions` alone would make the response unparseable to every one of
them — household dates and reminders gone, while the weekday they confirmed sits in storage looking
healthy.

So v1 is **additive**. It carries `editions`, and alongside them a deprecated projection of exactly
**one** edition: the one governing the day of the read. Never a blend — the operator inverted the parity
between years, so a merged rule is a rule nobody published, and a merged `verification` would let one
year speak for another.

**The projection is judged by what the old client sends, not by what it parses or even calculates.** A
response that validates says nothing about the dates an installed client puts on screen, and the dates
on screen say nothing about the notification it creates the evening before — the alarm has its own gate,
its own time zone, its own one-day window and its own idea of which morning it is. The governing
requirement is therefore stated over the notification: **every collection or notification a supported
legacy client produces must correspond to one the authoritative calculation also produces, on the same
actual date and with the same waste type.** It may be narrower. It may never invent a collection,
restore a displaced nominal date, change a bin or claim a verification nothing supports.

**Absence of a row is a positive statement, which is what makes clipping dangerous.** To the old
calculator a table is a list of exceptions: no row for a nominal date means the operator collects
normally that day. Removing a row therefore does not withhold a date — it asserts the opposite of what
the operator published. Rows are consequently selected by **nominal date alone**, and a row whose
landing falls outside the window is kept, not dropped. That is safe because the old calculator clips its
own output by actual date to the coverage it was given: a landing past the window is simply not
returned, so the old client loses one collection instead of inventing an ordinary one. Selecting by
landing instead turned "moved to the 27th" into "collected on the 26th" and sent a notification for it.

Narrowing the window to `coverage ∩ replacementAuthority ∩ weekYearRange` is not sufficient on its own,
because both published tables declare authority over 2026-12-26 and this ADR requires them to agree
about it. Copying one edition's rows and verdict over that day ignores the other table entirely — so an
old client kept a `verified` ordinary Biotonne collection, and sent a notification for it, on a day this
same backend withholds. The window is therefore also truncated by **everything else applicable to its
days**: a day is unsafe when another edition with authority over it is `changed`, or asserts a different
landing date or reason, and the window ends the day before the earliest unsafe day. One interval is all
the legacy contract has, so a safe tail beyond an unsafe day is given up — narrower is supported, wrong
is not. The verdict is likewise taken over every edition behind the window, so an unavailable neighbour
makes the projection `unverified` rather than leaving an unchecked day presented as verified. Rows are
clipped to the window, so the old client's arithmetic stays inside the period this backend stands behind.

**The projection fails closed wherever the updated client refuses to act.** The clearest case is the
time zone: a collection day is a date in the operator's zone, the updated reminder says nothing at all
when editions disagree about it, and a projection that quietly picked one of the two — or fell back to
UTC while copying the other into the body — would have the old client act on exactly the evidence the
new one declines. So editions disagreeing about the zone omit the projection.

The fallback when nothing is safely expressible is to omit the projection: an installed client reports
the rules unavailable and keeps its confirmed weekday, which is an existing and exercised path, and
nothing false is asserted on the way. `verification: 'changed'` is the legacy contract's own withheld
state and is used when a required document genuinely changed.

**Why this contract and not a new version.** Three designs were weighed after the compatibility
projection needed a second round of correction: keep the additive v1 contract with a provably safe
projection; freeze v1 at the AR-009 shape and move the multi-edition representation to a new version;
or stop projecting at all and answer every legacy read as unavailable. The additive contract was kept,
because the repeated corrections were not the contract's fault. Each was one inversion of the same kind
— a window or a row chosen by where a collection *lands* rather than by the nominal date it belongs to —
and the fix is one invariant, stated above, rather than a growing list of cases. A new version would
not remove the problem: v1 would still have to answer something across a year boundary, so the safe-
window question would simply reappear inside it, with a second contract and a second migration to
maintain. Answering every legacy read as unavailable would throw away a correct, verified year of dates
for installed clients in order to avoid a defect that one rule removes. Versioning stays available if a
future state genuinely cannot be represented; it is not warranted by this one.

The AR-009 validator **and calculator** are kept frozen in the repository, and the projection is proved
against both, because an installed client is software somebody is running rather than a schema we
control. Deployment order is **API first, then clients**: an updated client refuses an old backend's
response and reports the rules unavailable, keeping the stored weekday.

### A human review boundary stays, and nothing automatic moves it

`announcementsReviewedThrough` records how far a **person** has read the operator's free-prose
announcements. The refresh engine may detect that new announcements exist, and must surface them for
review — it must **never** advance that date because a page was downloaded. Downloading is not reading.

Where several editions underlie a range, the **earliest** review date is reported. A newer edition's
reading was made for that edition and says nothing about an older one.

### Official calendars are concurrent editions of one area (Phase 3)

Each published calendar file is one **edition** of one service area: its own manifest (`editionId`,
exact URL, declared coverage), retrieved, parsed, normalized and cached on its own. A service area is
`ServiceAreaSource { providerId, serviceAreaId, locality, areaName, timeZone, editions[] }`. Identity
(municipality, provider, area), edition identity, declared coverage, collection dates, freshness, and
what is retained versus what may be shown are separate values; no area is duplicated per year and there
is no active-year switch. Koblenz declares `calendar-2026` and `calendar-2027`, each covering its
calendar year, for all 34 areas.

**Reading.** A request reads every edition that could speak about a day in its range — its declared
coverage widened by a 31-day spillover margin, the furthest a file may publish outside its own period —
and no other, concurrently with at most four in flight, inside the existing per-retrieval deadline. A
request for June reads one file; one for late December reads both. A failed edition does not throw; it
is reported as an outcome. Beyond these, the editions that decide an entry touching the range are read
too (below), so a day is answered the same way whatever range contains it.

**Authority, evidence and eligibility are three different things** (revision 2 of Phase 3, after the
independent closure review found that each layer decided authority from whatever it happened to hold:
a file's array order, a retained snapshot, an omission timer, the last response to arrive, a decision
taken before an await). One model now runs from the source to the notification:

| Concern | Decided by | Never decided by |
| --- | --- | --- |
| Which statement of an entry is current (authority) | the area's accepted ledger, ordered by revision | file order, edition order, completion order, preferring the active one |
| Whether a publication still says it (evidence) | each edition's current retrieval, read in one synchronous view | a timer, the requested range |
| How fresh that evidence is | the retrieval of every edition that decides the day | the oldest retrieval of the response alone |
| Whether a collection is shown | settled + confirmed + still stated + not contradicted + usable day | the response the client happened to receive last |
| Whether a reminder is sent | the cache as it stands inside one hold, settings re-read there | a decision prepared before awaiting anything |

**The accepted ledger** (`source-ledger.ts`, per service area, municipality-independent). For each
upstream entry (`UID`) across every edition of the area the process keeps its **leading statements**:
the accepted statements no other accepted statement provably follows. A statement follows another only
when it has a higher `SEQUENCE`, or an equal one with a later `LAST-MODIFIED` on both sides
(`precedes`). The entry is **settled** when every leading statement says the same thing; leading
statements that say different things with no order between them are a **dispute** (revision 3: two
agreeing statements at incomparable revisions stay two witnesses, so a later statement must follow
both). Each leading statement records which editions have
published it. Per edition, the ledger also keeps the furthest revision each `UID` reached in that
edition's own files.

- *Admission* (`admitRetrieval`) happens once per successful retrieval, inside the cache's refresh and
  in the same synchronous step that stores the retrieval, so no reader observes one without the other.
  A statement that precedes a leading one is history and changes nothing; one that follows replaces
  everything it follows; one at the same revision with the same content is merged (the edition is
  added to its publishers); any other unordered one — different, or agreeing at an incomparable
  revision — is added as another witness (revision 3, finding 2). Leading statements are the maximal elements of everything
  accepted, so the result does not depend on the order retrievals arrive in (tested over all 24 orders
  of four retrievals).
- *Regression.* A file stating an entry below a revision **the same edition** already published is
  refused as a whole (`revision-regressed`): a replayed or rolled-back copy. Its previous retrieval keeps
  serving under the ordinary stale limit; past it the edition's days are `invalid`. A neighbouring
  edition publishing an older statement is not a regression, only history.
- *Cardinality.* `UID` must appear exactly once per entry; `STATUS`, `SEQUENCE`, `LAST-MODIFIED`,
  `SUMMARY` and `LOCATION` at most once; `STATUS` is `CONFIRMED` or `CANCELLED`; `LAST-MODIFIED` is an
  explicit UTC instant. All are read from the entry's own text — the parser library keeps one of two
  repeated values and drops the other, which is how a file stating both `CONFIRMED` and `CANCELLED`
  had been read as whichever it kept. Anything else refuses the edition (`event-invalid`).

**Cancellation semantics.** A cancellation is an ordinary leading statement. It is undone only by a
statement of the same entry that provably follows it; an equal-revision confirmation, an undated one
against a dated one, or two statements with no `SEQUENCE` at all are a dispute — neither is served and
the day is `invalid` — until an ordered statement resolves it. A file that stops mentioning a cancelled
entry leaves it cancelled and its day answered. A cancellation of one `UID` and a confirmation of the
same collection (ADR 0003 content identity) under **another** `UID` are a contradiction, reported
`invalid`, never a silent veto; two `UID`s that both cancel it, or one cancelled and one merely omitted,
settle it as not taking place.

**Accepted-state lifecycle of one entry.**

| Leading state | A deciding edition's current retrieval | Day the statement names | Other days the entry touches |
| --- | --- | --- | --- |
| settled, confirmed | states it | served; as fresh as the stating editions | as fresh as those editions |
| settled, confirmed | read, no longer states it (omission) | withheld, `invalid` — however long it lasts | as fresh as the publishers |
| settled, confirmed | not usable | withheld, `unavailable` / `invalid` | same |
| settled, cancelled | states it, or omits it | nothing; as fresh as the publishers | same |
| settled, cancelled | not usable | nothing; `unavailable` / `invalid` | same |
| disputed | any | withheld, `invalid` | as fresh as every disputant's publishers |

An omission is resolved only by a statement: the entry confirmed again, an ordered move or
cancellation, or the same collection restated under another entry. Revision 1 let an omission expire
after the stale limit, which turned seven days of silence into "nothing scheduled"; that rule is gone.
Knowledge lifetime (the ledger, for the process) and evidence freshness (each retrieval, 6 h fresh,
7 d stale-if-error) are now separate: an expired retrieval makes a day `unavailable`, it never
re-enables an older statement.

**Reconciliation** (`edition-reconciliation.ts`). A request reads every edition that could publish
about a day in its range (declared period ± 31 days) and then, until nothing is added, every edition
that published a leading statement of an entry touching a day in it (`decidingEditions`) — so a day
whose collection another year's file moved away is decided by that file whatever the range. After the
reads complete, the answer is computed from one synchronous view: the ledger and every consulted
edition's **current** retrieval (`ScheduleCache.current`), not from what each read happened to return.
A day's state is the worst of the editions that declare it and of the evidence behind every entry that
touches it (a leading statement names it, or a current retrieval states the entry on it). A collection
is served only on a day whose state is usable. `meta.editions` names every consulted edition,
`retrievedAt` stays the oldest of them, `freshness` is `stale` if any is. **Range independence** follows
from construction: a day's state and collections depend only on the ledger and on editions that are
read for every range containing the day; tested by single-day against wide comparisons over every
three-step history of a bounded alphabet (1 458 histories), and live over 34 areas in three host zones.

Withholding is per day: when one entry on a day is disputed or unconfirmed, the other collections of
that day are withheld too in a `partial` answer, because the period contract describes days, not
categories. That is the narrowest scope the contract can express, and it is stated as such.

**Collection modes are declared** (API, additive). `meta.coverage.collectionModes` names, for each
declared waste type, exactly once and in the order of `wasteTypes`, every `collectionMode` its events
can carry, derived from the provider's summary mapping. The api-client and the extension's stored
payload schema refuse a response or an entry with an event outside its declaration (a curbside
`hazardous` or `small_electronics` collection) or with a declaration that does not match `wasteTypes`;
the reminder drops any official collection whose mode is not declared before an instruction is formed.
The frozen AR-009 client strips the new member and is unaffected. Since revision 3 a declaration only
narrows: the trusted policy in the domain (`collection-policy.ts`) bounds it, so a response that
declares curbside hazardous waste is refused by the route, the extension and the web (I8 below).

**Ordering in the extension** follows the area snapshot, with a compatibility path
for earlier answers. See [Phase 3 revision 8](#phase-3-revision-8) below.

**Delivery guarantees** (`showReminder`). Preparation — bringing the cache up to date, calculating
household bins — awaits the network and can take seconds. The decision is then taken inside one hold of
the cache (`holdingCache`): the official collections due are read again from the stored entry through
the gateway's withdrawal checks, the settings are read again, the morning is checked against what was
shown, the morning is accepted, the notification is created and recorded (revision 3: accepted in
memory first, so a refused record cannot let a second alarm submit it — finding 7; reminders switched
off end the run at any point — finding 6; a withdrawal since the decision blocks it — finding 5).
Within one worker, a cancellation stored by a concurrent refresh therefore lands before the decision and
is honoured, or after the notification exists; concurrent alarms are serialized, so one morning is
notified once. Not claimed: exclusion of another worker instance, of a settings save completing between
the final check and the creation (settings are linearized at that check), or exactly-once delivery
across a worker restarted between creating and recording (at least once). A notification the browser
refuses is reported, forgotten and not recorded, so a later alarm reminds again. A drop-off whose window cannot be stated is left out, with its category; every
other collection of the morning is still announced.

**Requirements for Phase 4** (recorded here, not implemented):

- *Accepted state* is the ledger (leading statements with their publishing editions, per-edition
  revision high-water) plus, per edition, the latest accepted retrieval and its time. Retrievals and
  ledger changes must commit in one transaction; the evidence an answer reports must name committed
  state only.
- *An authoritative update* is a successful, well-formed retrieval admitted by `admitRetrieval`. A
  refused one changes nothing but is recorded with its reason.
- *Must survive a restart*: the ledger, the high-water marks (otherwise a replayed older file is
  accepted after a restart — today's documented limit), cancellations and disputes, and the retrievals'
  times, so evidence names keep ordering across processes. Server time must be monotonic per edition.
- *Cancellation history* is part of accepted state, not of a cache: it must never expire on a timer.
  Retention of entries no edition publishes any more is a policy decision Phase 4 has to make
  explicitly; the process currently keeps every `UID` it accepted for its lifetime (bounded by the
  operator's files: about 1 700 per area and year).
- *Generic versus provider-specific*: parsing cardinality, lineage, ordering, reconciliation and mode
  declaration are generic; the summary mapping, manifests, reviewed exceptions (each pinned by summary,
  exact `LOCATION`, instants and date) and label aliases are provider data.

**Alternatives considered in revision 2.** Patching each finding where it surfaced (a cardinality check
here, a later timer there) — rejected, because the same root cause, authority taken from whatever a
layer holds, kept reappearing at the next layer. Resolving disputes by preferring the active or the
newest-retrieved edition — rejected: it is exactly the arbitrary order the review found. Keeping
omissions per edition with expiry — rejected: expiry conflates knowledge lifetime with evidence
freshness. Matching cancellations across `UID`s by content — rejected: it lets one entry silently veto
another. Withholding only the disputed category within a day — not expressible in the period contract;
deferred to a contract change if ever needed. Ordering cached schedules by `meta.retrievedAt` or by
arrival — rejected: one is the oldest retrieval, the other is completion order. Making the whole
reminder run one transaction — rejected: holding the cache across network requests would block the
popup and every refresh for seconds; only the decision is held.

**Revision 3 of Phase 3: authority that survives every order, failure and restart.** The independent
closure review of revision 2 found nine defects (findings 1, 1b and 2–8) with one shared shape: a layer
still took an answer from whichever value it held, and lost something when two values agreed or when a
write failed — two agreeing witnesses collapsed into one, a contested positive kept because the two
answers shared no days, a decision dropped because storage refused it, a check made one await before the
act it guarded, a category's collection method taken from the response that stated it. Each invariant
below is stated once and enforced at every boundary it names.

| # | Concern | Invariant | Enforced in |
| --- | --- | --- | --- |
| I1 | Source identity and revision authority | An entry is identified by its `UID` across all editions of an area. One statement supersedes another only by `precedes` (higher `SEQUENCE`; equal `SEQUENCE` and a later `LAST-MODIFIED` stated on both sides). Leading statements are the maximal elements of everything accepted; two leading statements merge only at the **same revision with the same content**, so distinct witnesses that agree are kept apart. The entry is settled iff every leading statement says the same thing (`settledOf`). | `source-ledger.ts`, `edition-reconciliation.ts` |
| I2 | Cancellation and reinstatement | A cancellation is undone only by a statement that provably follows **every** leading witness. A confirmation that follows one witness but is incomparable with another (one dated cancellation, one undated) leaves a dispute; the day is `invalid` until an ordered statement resolves it. | ledger; tested over all six orders of three witnesses, within and across editions |
| I3 | Retrieval completion order | The accepted state after a set of retrievals does not depend on the order they complete in; nor does a day's answer depend on the request's range. | ledger permutation tests; route completion-order tests (gated providers) |
| I4 | Accepted state versus freshness | Which statement is current (I1) is never decided by which retrieval is newer; freshness only decides whether a day may still be served (fresh, stale, `unavailable`). An expired retrieval withholds, it never re-enables an older statement. | reconciliation (unchanged from revision 2) |
| I5 | Reconciliation across editions and windows | On the server, I1–I4. In a client (revision 5), what is known about an area is a **join-semilattice** of witnesses (`schedule-knowledge.ts`): a witness is one retrieval vector (`meta.editions`) with its declaration and what it stated per day; `compareEvidence` orders vectors per calendar (a calendar one side lacks is older than any retrieval); a witness another supersedes is removed with every statement only it made, on **every** day, asked about or not. A day is presentable only when exactly one statement remains and every remaining witness made it; two statements dispute it (`invalid`), a remaining witness that said nothing leaves it unverified, no statement leaves it unknown (both `unavailable`); remaining witnesses under two declarations dispute every day. `join` is commutative, associative and idempotent, and nothing is ever joined into a vector no answer stated, so the result is independent of arrival order and repetition and agreement never adds authority. Presentations carry the per-calendar minimum of the remaining vectors and the oldest retrieval, and are never fed back as answers. An `unavailable` day is no statement. | `schedule-knowledge.ts` (`observe`, `join`, `verdictOf`, `project`) |
| I6 | Persisted versus in-memory state | One store (`schedule-cache.ts`) owns the cache entry (version 3: `history`, knowledge) and the markers (`schedule-tombstone.ts`) and changes both inside **one serialized hold**. Disk holds the knowledge of the current history; memory holds only what storage refused (`unrecorded`, joined into every read and carried by the next accepted write) and the areas this worker withdrew and has not recovered durably. A refused cache write also records the retrieval vectors of what was decided (`protects`) in the marker: after a restart they are witnesses that state nothing, so whatever they supersede on disk is not presented and nothing is invented for the days the lost answer spoke about. A protection marker is removed only once the durable entry holds every protected vector or a newer one; a marker whose removal is refused is harmless. A restart loses memory; the marker then speaks for it. | `schedule-cache.ts` (`recordAnswer`, `readSchedule`, `withdrawSchedule`, `stateOf`, `persist`), `schedule-tombstone.ts`, `worker-memory.ts` |
| I7 | Storage failure and recovery | No storage fault turns a known loser into live data: a refused write is reported to the caller as `withheld` naming the requested range `unavailable`, never as the incoming response; an unreadable cache or marker store is **unknown** — nothing about the area is presented, and the answer is kept in memory and decided with the next operation that can read both. A withdrawal is given a **generation** above every one recorded for the area (marker `token`); an entry is current only when written under the withdrawal's generation and observed after it. Requests started before a withdrawal are refused inside the hold (`isCurrent`); the first durable answer after it starts the new history, and every later answer is joined with it like any other (no answer is ever decided "on its own"). Recovery of refused decisions happens on the next accepted write of any area. If every store refuses, a restarted worker has only what disk held (accepted limit). | `gateway.ts` (`cacheSchedule`, `restoreCachedSchedule`, `invalidateCachedSchedule`), `schedule-cache.ts`, `schedule-tombstone.ts` |
| I8 | Notification eligibility and final submission | An event may cause an instruction only if the **trusted policy** permits its category in its mode (hazardous waste and small electronics only at a drop-off), whatever the response declares; a drop-off only with a window in the source zone, starting on the event's source-local date, ordered at full precision, and with a non-blank place. Ids are unique or exact duplicates (collapsed); the server and the stored payload refuse a conflicting pair, and the reminder drops both of its events. Calculated household bins are residual and bio only. The final checks — reminders enabled, still the same selection, no withdrawal since the decision (epoch), not already accepted — run with nothing awaited between them and `notifications.create`, which is the linearization point. The morning is accepted in memory before creation, forgotten if creation is refused, and recorded best effort; a failed record is retried, and the accepted morning is never submitted twice in one worker. **One morning per notification** (revision 4): the target is the source-local tomorrow in the official calendar's zone; household rules stated in another zone are dropped and the official actions kept; immediately before acceptance the run checks that the source-local date is still the one it decided for, and a run that crossed midnight is abandoned and evaluated once more for the new date. Mornings are recorded per area in one bounded list (`local:shown-reminders`, the newest 64 by date; the legacy `local:last-reminder` is still written and honoured), so switching areas never re-announces one. | `collection-policy.ts` (domain), API route, extension contract, cache, `reminder.ts`, `reminder-state.ts`, web `response-invariants.ts` |
| I9 | Settings changes during async work | Settings are re-read inside the decision hold; a run whose settings turned reminders off, or changed the selection, ends without notifying — also when the change lands before the run's first settings read resolves. A withdrawal advances a worker-wide epoch synchronously, before its first await, and stamps its area; a run captures the epoch **before it reads the settings** (revision 4; revision 3 sampled it after preparation), so a withdrawal landing anywhere in the run is seen by the final, synchronous check. The area's last known withdrawal status — `withdrawn` or `unknown` — withholds **every** instruction, calculated household bins included, until a fresh answer for the area is stored durably. | `reminder.ts`, `withdrawal-epoch.ts` |

**API error status.** When a strict request cannot be answered, the status describes the **requested**
days, never a neighbouring edition: any requested day `unavailable` → 503 `UPSTREAM_SOURCE_UNAVAILABLE`;
otherwise any `invalid` → 502 `UPSTREAM_SOURCE_INVALID`; otherwise (not published) 422
`SCHEDULE_RANGE_NOT_COVERED`. Unavailability ranks first because it is the transient one: a client
retries it, whereas an invalid day stays invalid until the source changes.

**The route refuses what it cannot stand behind.** Before serialization the events route checks the
same domain rules as every client — declared coverage well-formed and within the trusted policy, every
event of a declared type and mode, every event permitted by the policy and internally consistent (I8),
every event on a usable day, identities unique or exact duplicates (collapsed) — and answers 502 when
any fails. An installed AR-009 client knows nothing of declared modes, so the server is its only
defence (closure review, finding 1).

**Decisions and rejected alternatives (revision 3).**

- *Keep witnesses apart (chosen)* versus *merge agreeing statements* (revision 2) — rejected: merging
  two incomparable revisions into one witness loses the one a later statement does not follow, so a
  cancellation could disappear (finding 2). Versus *a total order by retrieval time* — rejected: it is
  completion order again (I3).
- *The per-edition revision high-water stays as one value* (`furthest`): it is provably lossless for the
  only question asked of it — whether a new statement precedes anything the edition already published —
  because `precedes(c, furthest(a, b))` holds iff `precedes(c, a)` or `precedes(c, b)`.
- *Trusted policy in the domain (chosen)* versus *trusting the declaration* — rejected: a response cannot
  authorize itself (finding 1). Versus *a policy per provider* — deferred: Koblenz is the only provider,
  and every source in scope collects hazardous waste and small electronics only at a drop-off; the
  declaration may still narrow the policy, never widen it. The api-client stays a structural transport
  with no workspace dependency (its import-graph test); each consumer applies the domain rule at its own
  boundary instead of a mirrored copy that could drift.
- *Disputes at the evidence join (chosen)* versus *keeping the stored entry* (contested positive
  survives) or *the newest arrival* (completion order) — both rejected. Versus *carrying per-day
  evidence* in `meta.editions` — rejected for now: it would change the public contract, and
  quarantining the disputed day is safe until an answer that is newer for that day arrives.
- *In-memory fences (chosen; replaced in revision 5 by unrecorded knowledge plus protection vectors)* versus
  *retrying the write until it succeeds* — rejected: it blocks every
  caller behind a failing store. Versus *answering from disk on failure* — rejected: that is finding 4.
  Fences are lost on worker restart; the disk then decides, which can resurrect an older entry only if
  the restart falls between a refused write and the next successful one (residual risk, below).
- *A synchronous epoch for withdrawals (chosen)* versus *re-reading the tombstone before creation* —
  rejected: the read is an await, so a withdrawal could still land after it. The epoch is keyed by
  provider and area without the API origin, so a withdrawal under one origin also blocks another: it can
  only withhold, never deliver.
- *Accept-then-create (chosen)* versus *record-then-create* — rejected: a refused record would block
  the morning forever. Versus *create-then-record* (revision 2) — rejected: a refused record let the
  next alarm submit again (finding 7).

**Residual risks (revision 3).** In-memory state does not survive a worker restart: a decision whose
write storage refused is re-taken from disk afterwards, and a morning submitted but not recorded may be
submitted once more by the restarted worker (at least once, never twice in one worker). Another browser
profile or worker instance is not excluded. `notifications.create` resolving is evidence that the
browser accepted the notification, not that the operating system displayed a banner. The ledger grows
with every distinct `UID`, publisher and unresolved witness over the process's lifetime; it is bounded
today by the operator's files, not by a policy, and retention is a Phase 4 decision — expiring
decisions to save memory would reintroduce the false positives revision 2 removed.

**Revision 4 of Phase 3: the client decides per day, then projects.** (History: the client model of this
section — per-day claims, evidence joins, fences, pending answers — is **superseded by revision 5** below and no
longer exists in the code. It is kept to explain the review trail.) The closure review of revision 3
reproduced, with real answers of one API process delivered to the built extension, a cancelled paper
collection coming back as live data and as two notifications (finding 3 / A), a transient read or write
failure returning the known loser (4 / B), a withdrawn area still producing a calculated instruction
(5 / C), the popup presenting the very day the worker had just disputed (D), a gap hiding independent
later collections during an outage (E), a notification combining two mornings or saying "tomorrow" after
midnight (F), and an area switch re-announcing a recorded morning (G). One cause underlies A, D and E:
revision 3 reduced each answer to its first presentable window **before** ordering it, so the days
outside that window were never compared, a known correction could vanish before it ever became a
dispute, and a stronger clock was attached to claims it never supported.

*Where authority comes from.* The server's ledger decides which statement is current (I1–I4). A client
receives answers; each partitions its range into periods and names, per calendar, the retrieval its
accepted state comes from (`meta.editions`). That evidence is the only order a client can know: transport
order is meaningless, `meta.retrievedAt` is the oldest retrieval across calendars, and two calendars'
clocks are incomparable. So the client keeps a **claim per day** — its state (`fresh`, `stale`, `invalid`,
`not_published` or `disputed`), the evidence it was decided on and when this client stored it — and the
events of the read days. Every answer is decided day by day against the claim for that day (I5), and only
the decided claims are projected onto a request: the first run of presentable days of **that** range,
with every other requested period named. Retention is per claim (seven days from its storage). An entry
revision 3 stored is converted, not evicted: its served days become claims, its disputes stay disputed,
its stated `invalid` and `not_published` gaps stay what they were, and nothing else is invented.

*Alternatives considered.*

- *A snapshot id or sequence number from the server* — not chosen. It would totally order the answers of
  one process, but it changes the public contract; it would have to survive a server restart and span
  several instances, which needs the durable server state of Phase 4; and it orders answers, not
  statements, so a narrower later answer would still have to be merged per day. Deferred to Phase 4,
  together with durable server state; the per-day client model does not preclude it.
- *The newer timestamp wins* — rejected: `meta.retrievedAt` orders nothing across calendars, and the
  reviewed natural case is exactly an answer with a newer 2026 clock and no 2027 clock at all.
- *Whole-answer replacement after reducing to the first window* (revision 3) — rejected: findings A and E.
- *Per-day evidence on the wire* — not needed: periods and per-calendar evidence suffice once the client
  keeps the per-day bookkeeping itself. The API contract is unchanged.

*A disputed or unreadable request is its own state.* When every requested day is withheld, the worker
answers the typed failure `withheld` with the withheld periods — distinct from an unreadable response
(`invalid_response`) and from an unreachable service — and the popup ranks it above any restore, so the
first settled render after the decision and every reopen withhold the disputed day, with a localized
notice and a retry. A refused cache write is reported the same way (I7).

*Ordering guarantees, for one service worker of one browser profile.*

1. The decided claims do not depend on the order answers arrive in: evidence orders them, and where it
   does not, the day is disputed in every order (tested over every order of the three natural answers).
2. A dispute or gap on one day withholds that day only; a reminder asks for its one target day.
3. An answer whose effect is unknown — storage refused it, or the markers could not be read — is never
   presented as decided, in this worker or a rebuilt one (I6, I7).
4. A withdrawal that begins at any point after a reminder run started is seen by its final check; an
   area withdrawn or of unknown status gives no instruction at all until a fresh answer is stored (I9).
5. One notification names one morning, keyed by that morning; a run that crosses the source's midnight
   is evaluated again for the new date (I8).

These are guarantees of one worker over the storage it can read. Delivery is **at least once**, never
exactly once: a morning submitted whose record storage refused can be submitted again by a restarted
worker. Two profiles, two worker instances or two devices are not coordinated.

**Residual risks (revision 4).** If every store refuses — the cache write **and** the `unpersisted`
marker, or the eviction **and** the withdrawal marker — a restarted worker has nothing durable that says
so, and the older record on disk decides again (reproduced by the reviewer's `allWrites` case); no
persistence guarantee is possible then. An answer older than everything recorded for the area adds
nothing, not even on days nothing recorded speaks about: a server that answers from an older retrieval
(for instance after losing its state) yields no new days until it reads the source again, which costs
availability, never correctness, and is bounded by retention. The withheld notice names each period with
the shared sentence for a day that could not be loaded; that a day is disputed is said by the notice's
heading and text, not per period. The server's ledger is still in memory, so a server restart is
answered from fresh retrievals — correct by evidence, and the durability itself is Phase 4.

**Revision 5 of Phase 3: what the client can know, and a model that claims no more.** The closure review of
revision 4 delivered four sequences to the built extension that each ended in a real Chromium notification for a
collection that was not current: a cancellation protected by the `unpersisted` marker was released by an unrelated
answer that covered other days (finding 1); two answers requested after one withdrawal raced, and the older one
became the new history (finding 2); three pairwise incomparable answers, two of which agreed, manufactured a joined
"authority" that outranked the third (finding 3); and a collection moved twice, each move answered narrowly, was
announced on every date it had ever had (finding 4). They share one cause: revision 4 kept a claim **per day** and
compared an answer only on the days it covered, so knowledge about one day was never allowed to invalidate another,
and it combined evidence into vectors no server ever answered from.

*What one answer is evidence of.* An answer names, per calendar, the retrieval its accepted state comes from
(`meta.editions`); within one server process it is a function of those retrievals, and a narrower request is the
wider answer filtered (I3). A retrieval is a whole calendar read at once. So a newer retrieval of a calendar
supersedes what an older one said about **every** day — including days the newer answer was not asked about — while
saying nothing about those days. Nothing the extension receives identifies a collection across dates: event ids
name occurrences, and `UID`s never leave the server.

*Two histories the extension cannot tell apart.* An answer read at 10:00 states paper on the 21st; an answer read at
14:00 for the 22nd alone states paper on the 22nd. In history H1 the collection moved from the 21st to the 22nd; in
H2 the 21st stays and a second collection was added on the 22nd. Both deliver identical bytes for the 22nd
(`schedule-knowledge.test.ts`, "two different histories"), and in a third history the 21st was cancelled outright.
Any rule that keeps presenting the 21st is wrong in H1; any rule that drops it as moved is wrong in H2. Only an
answer at least as new that covers the 21st decides it. Even an exposed `UID` would not decide H2 versus a
cancellation, and a content digest of the snapshot would only say *that* something changed. Hence the model below
presents nothing an older retrieval alone said once a newer one exists, and recovers by revalidation: the popup and
the reminder always request today and the next 90 days, so the next ordinary request re-covers every stored day.

*The model* (`schedule-knowledge.ts`, I5). Knowledge is a set of **witnesses** — retrieval vectors with their
declaration and observation time — and, per day, the **statements** made (read with its complete events, `invalid`,
`not_published`) with the set of witnesses that made each. It is kept as an antichain: a witness another supersedes
is removed together with every statement only it made. Equal vectors are one witness (the same calendar state asked
about different days). A day's verdict: one statement made by every remaining witness → presentable; two statements
→ disputed; a remaining witness that said nothing → unverified; nothing → unknown.

*Properties, and when they hold.* `join` is commutative, associative and idempotent (canonical bytes; tested over
seeded random histories against an independent reference model, and over all orders of the review's sequences), so
the result is independent of arrival order, repetition and of the order in which disk, memory and markers are
combined. It never forms a vector that no answer stated, so agreement adds no authority: P(12:00, 10:00),
Q(10:00, 12:00) and N(11:00, 11:00) stay concurrent and the day they disagree on stays disputed in all six orders,
until a witness that supersedes all of them, e.g. (17:00, 17:00), decides it. Disagreement is preserved until such a
witness arrives. These hold within one area and one declaration of the source, for answers of servers whose
retrieval times are monotonic per calendar (I1–I4, and the Phase 4 requirement below); retention is the one
time-dependent rule. Forgetting is never allowed to present a day: when a witness expires (seven days after it was
last observed, stamps in the future invalid) or the antichain exceeds eight witnesses, only days presentable before
keep their statements. Presented evidence is the per-calendar **minimum** of the remaining vectors and the oldest
retrieval, and the gateway never turns a presentation back into an answer.

*Protection scope* (finding 1, I6). When storage refuses the write of a decision, the marker records the decision's
retrieval vectors (`protects`, a few dozen bytes). After a restart they rejoin as witnesses that state nothing: what
they supersede on disk is removed, so the days the lost answer could have changed are not presented, and nothing is
invented for them; every other day keeps its verdict. Evidence sufficient to clear a protection record: a durable
entry that holds each protected vector or a newer one — then disk itself says what the marker said, whichever days
later answers covered. An unrelated answer (another area, another day, an older retrieval) clears nothing; an older
answer recorded after the restart is stored beside the protected vector and stays superseded by it.

*Ordering and ownership* (finding 2, I7). One store owns both storage items, and every operation — read, record,
withdraw, the reminder's final decision — runs in one serialized hold, so no operation acts on a basis another is
changing. A withdrawal marks the area in memory synchronously, then records a generation above every generation the
marker and the entry name and evicts the entry; requests started before it are refused inside the hold; the first
answer stored durably afterwards starts the new history with that generation, and every later answer — older, newer
or incomparable — is joined with it. Neither completion order lets an older contender become the history: the newer
one supersedes it whenever both are known. A second withdrawal during a recovery voids it; a refused recovery stays
in memory and in the marker; withdrawing another area never touches this one.

*What survives a restart.* Disk: per area the knowledge of its current history (version 3 entry), and the markers
(withdrawal generations, protected vectors). Lost: unrecorded decisions and unrecovered withdrawals of the worker,
for which the markers then speak. If both the cache write and the marker write are refused, a restarted worker has
only what disk held — no storage-backed client can do better (accepted by the review as a limit).

*Alternatives assessed.*

- *A — keep the API, fix client reconciliation (chosen, with C's conservative invalidation).* The client cannot
  identify collections across dates, so it must not infer moves; it can know which retrieval is newer and invalidate
  everything an older one said. Cost: after a narrow newer answer, older days are withheld until the next covering
  request — availability, never safety.
- *B — an additive API snapshot id or digest, or per-event identity.* Rejected for this phase: a snapshot id orders
  answers of one process only (it must survive restarts and span instances, which needs Phase 4's durable server
  state), a digest says that the snapshot changed but not what, and a `UID` does not separate the histories above.
  None of them makes a narrow answer speak for days it did not cover, so the client would still need A's
  invalidation. Not precluded: a durable server can add a monotonic snapshot vector later and the client can treat it
  as one more calendar in the evidence vector without changing the model.
- *C — authoritative backend with targeted revalidation.* The server already is authoritative within a process
  (I1–I4); durable cross-process authority is Phase 4. The client-side half — conservative invalidation and
  revalidation through ordinary covering requests — is what A uses.
- *Extend `mergeAnswer` per finding* — rejected: each blocker was a day-local rule meeting knowledge it could not
  represent (another day's supersession, a protected vector, a joined clock).

*Migration* (**corrected in revision 6**). Revision 5 stated here that a released (or revision 3) entry becomes one
witness. That was wrong: a released entry carries neither `coverage.collectionModes` nor `evidence`, both of which
the revision 5 entry schema requires, so such an entry failed validation and was **dropped** on read; the conversion
described never took effect, and its test seeded a fixture that no released build wrote. Revision 6 drops released
entries deliberately and says so (see *Revision 6 of Phase 3*, "Storage of earlier builds"). Revision 4's version 2
entry was never released and is dropped. The revision 5 statements about withdrawal and `unpersisted` records are
superseded by revision 6, which does not read the released marker map either.

*Phase 4 responsibilities.* Durable server state that keeps retrieval times monotonic per calendar across restarts
and instances (the client's order depends on it); optionally a monotonic snapshot component in `meta.editions`; and
scheduled refresh so that covering answers keep arriving while the popup is closed.

**Residual risks (revision 5).** Availability: after a narrow newer answer, a day only an older retrieval spoke for is
withheld until a covering answer arrives (product requests always cover 90 days, so this needs an API-level narrow
request or a partial answer); a partial answer whose vector lacks a calendar the stored one has is superseded and adds
nothing. Total write loss (cache and marker both refused) leaves a restarted worker with disk as it was. A storage
refusal is shown with the withheld notice, whose text speaks of contradicting information (unchanged from revision 4).
Delivery stays at least once across a restart between creation and record; other profiles or instances are not
coordinated.

**Revision 6 of Phase 3 (historical).** For current storage, ordering and restart
guarantees see [revision 8](#phase-3-revision-8). The closure review of
revision 5 returned seven major findings, each carried to a real Chromium notification or a missing one:

1. a cancellation whose write was refused was released when a later comparison against disk could not read it;
2. a refused write of a contradiction at an equal retrieval left the day presentable after a restart;
3. one transient error reading the marker store left a validated cancellation only in memory;
4. a correction of 2 February was vetoed by a `calendar-2026` coordinate that cannot affect February, so the
   reminder on 1 February was missed;
5. beyond the witness bound, forgetting the oldest witnesses brought back a superseded day;
6. one occurrence identity stated on two days was presented on both;
7. a second withdrawal at the same instant as the recovery from the first was taken as already recovered.

All seven were reproduced on revision 5 before any change: by repository tests that fail there with an assertion
(`background/closure-v5.test.ts`), and by the same sequences in a disposable Chromium against the built extension.

*Architecture, reassessed.* Three designs were compared against reordering, incomplete coverage, cancellation safety,
restart and storage failure, availability, compatibility, complexity and Phase 4:

- *A — correct the client model alone.* Findings 1–3 and 5–7 are client faults and are corrected in the client.
  Finding 4 is not: an answer's vector says which calendars the **answer** came from, not which ones each **day**
  depends on, so the client cannot know that `calendar-2026` cannot affect 2 February. Every client-side rule for it
  (a calendar's declared year, its spillover margin) is a guess the server's lineage rules can contradict — an entry
  decided by another year's file touches the day — and a wrong guess presents a stale day.
- *B — a backward-compatible API extension.* The server's reconciliation knows each day's basis exactly: the editions
  read that reach the day, and the editions of the leading decisions of every lineage touching it. It now says so in
  `meta.basis`. **Chosen**, together with A for the client faults: the contract is corrected rather than a heuristic
  added.
- *C — a thin client* that keeps nothing and always asks. It removes persistence faults by removing persistence, and
  with it the offline evening reminder and the popup's restore, and it moves the race to the network. Rejected for
  this phase. Phase 4 makes the server durable; it does not make the client stateless.

*The basis contract* (API, additive). `meta.basis` partitions the requested range into runs
`{ from, to, editions }`: for each day, the editions read that reach it plus the editions deciding an entry that
touches it (`basisOf` in `edition-reconciliation.ts`), equal neighbouring days merged. The API always sends it. The
api-client accepts its absence, since a server from before revision 6 does not send it. When present it must
partition the range, name only editions of `meta.editions`, name each once, and name at least one on every usable
day; otherwise the response is refused. A client reading a response without it treats every edition of the response
as the basis of every day. That is coarser, never wrong. Installed AR-009 clients ignore the member (verified
against the frozen validators). Rollout: deploy the API before the clients; a client never needs the member to be
safe, only to recover finding 4's correction at once.

*Identity and supersession* (`schedule-knowledge.ts`).

- **Witnesses.** A witness is *real*, meaning one state the server answered from, or *opaque*: a conservative summary
  made by compaction, which states nothing.
- **Claims.** Per day, a claim records its witness, its basis, its state (`fresh`, `stale`, `invalid`,
  `not_published`, or `withheld` for an expired or compacted claim) and its events.
- **Supersession of a real claim.** A real witness supersedes it when it read every calendar of the claim's basis no
  earlier and one of them later. It also supersedes it when it read every calendar the claim's witness read, no
  earlier, plus one that witness never read (the November case). An answer names every calendar bearing on its range,
  so the missing calendar either did not exist for the server yet (a ledger only grows), when it may bear on any of
  that witness's days, or bears on none of them. The client cannot tell which, so the claims go: in the second case at
  a cost in availability only, on days the newer witness did not answer itself. This rule is witness-level and
  survives witness removal.
- **Supersession of an opaque claim.** Only a real witness strictly newer on every calendar of its basis supersedes
  it. An opaque witness supersedes nothing.
- **Verdict**, in this order:
  1. no live claim: *unknown*;
  2. an opaque or withheld claim: *unverified*;
  3. an occurrence identity stated differently anywhere: *disputed* on every day it appears (finding 6);
  4. differing content or declaration: *disputed*;
  5. a witness without a live claim on the day that read a basis calendar later, unless a speaking witness read
     everything it read no earlier: *unverified* (finding 4: a witness that read nothing the day depends on cannot
     veto it);
  6. otherwise *presentable*: stale when any supporting claim is stale, with the evidence, retrieval and observation
     of the supporting witnesses only.

*Bounded, never forgetful* (finding 5).

- A witness is removed only when it has no live claim and another real witness read everything it read no earlier.
- Beyond eight witnesses, every opaque witness and the least recently observed real ones are compacted into one
  opaque witness. It holds the latest retrieval per calendar and, on each day any of them spoke about, one withheld
  claim over the union of their bases. Compaction can cost availability; it never presents a day the uncompacted
  knowledge would not. Tested at 8, 9, 10 and 12 witnesses, across orders, a restart and recovery.
- Retention: seven days after its last observation (or with a stamp ahead of the clock) a real witness keeps its
  vector and loses its statements. Claims on presentable days are dropped; others become withheld.
- Retention applies to stored knowledge **before** new evidence is combined with it. When two observations of one
  witness merge, the one that still states something keeps its stamp. Otherwise a clock that once ran ahead would
  expire every equal fresh answer with it.
- Past-day pruning was removed: it dropped claims that other days' verdicts depend on.

*Persistence and recovery* (findings 1–3; `schedule-cache.ts`, `schedule-tombstone.ts`). Per area, a **record**
`schedule-cache:<origin>|<provider>|<area>` holds a history (`barrier`, `knowledge`) or a withdrawal (`withdrawn`).
Beside it, a **guard** `schedule-tombstones:<…>` holds the latest withdrawal identity and, per writing worker, the
knowledge of decisions the record could not take, as stated (at most eight components, folded beyond that). No
operation reads or writes another area's items. One serialized hold per worker covers every read, record and
withdrawal. Reads are retried once; writes are not. Per refusal:

| Refused | What remains on disk | A restarted worker |
| --- | --- | --- |
| record write | the decision in this worker's guard component | joins it with the record: the decision stands |
| record read (twice) | the decision in the guard component; nothing presented now | as above |
| guard read (twice) | the record, written with the decision behind the barrier it had; nothing presented now | applies the guard on disk to it, whatever it says |
| guard write or removal | the record with the decision | reads the record; a stale guard only blocks more |
| both writes | what disk held before | **the total-failure limit**: no storage-backed design can do better |

No operation claims atomicity across the two items. Each rule is safe in whichever order, and with whichever subset,
of its writes storage accepts; the acceptance matrix asserts every single-boundary case and the total-failure limit.
A guard that is present and cannot be parsed reads as a withdrawal (`unreadable-guard`), never as nothing.

*Withdrawal identities* (finding 7).

- A withdrawal marks the area in memory synchronously, then writes a fresh random identity to both items blind,
  together first and each alone on failure. It reads nothing, so no unreadable item can stop it.
- A record belongs to the current history only when it carries the guard's withdrawal as its `barrier`, so either
  write alone withdraws the area. Identities cannot collide or be ordered by a clock.
- The first durable answer afterwards starts the new history behind that barrier. A recovery whose record write was
  refused lives in the guard beside its withdrawal. Components are only ever written beside the withdrawal the guard
  names, and a withdrawal replaces them, so a restarted worker recovers from them when the record agrees with the
  guard about the withdrawal or is absent, and never otherwise.
- After recovering from its own latest withdrawal, a worker drops any older withdrawal the guard still names.

*Storage of earlier builds.* The whole-map items `schedule-cache` and `schedule-tombstones` of released builds and
revisions 3–5 are never read: their entries carry no basis or declared modes and cannot be ordered against anything
recorded now. Converting them would invent the evidence the model rests on. They are removed, best-effort, with the
first store operation of each worker. A released build's cached schedule is therefore not restored after the update;
the next ordinary request replaces it.

*Bounded storage.* Per area there is one record and at most one guard. A record holds at most eight witnesses, and
its days are those its answers covered (the product asks for today and 90 days). A guard holds at most eight
components, each bounded the same way. There is no sweep across areas: a record of an area the user no longer
selects stays until it is withdrawn or overwritten, bounded by the areas ever selected per origin (34 for Koblenz).

*Removed from revision 5:* `subsumes`, `unstated`, `frontierOf`, `veil`, `isOpaque`; the protection vectors,
numbered generations and the whole-map marker record (`readMarkers`, `writeMarkers`, `isWithdrawal`); the version 3
entry map; and past-day pruning.

*Phase 4 responsibilities.*

- Durable server state that keeps retrievals monotonic per calendar across restarts and instances; both supersession
  rules and the basis depend on it.
- The basis computed from that durable ledger.
- Scheduled refresh, so covering answers keep arriving while the popup is closed.

**Residual risks (revision 6).**

- *Total failure.* With both writes refused, a restarted worker has the disk from before the step. The matrix asserts
  it as a limit.
- *Availability of the November rule.* An answer whose range needed fewer calendars, at retrievals another witness
  read no later, loses the days only it covered until a newer retrieval arrives. Pinned by a test; it never presents.
- *Old servers.* A server without `meta.basis` gets the coarse fallback, so finding 4's correction waits for a
  request that needs no calendar the older answer read later. Tested as a documented limit.
- *Uncoordinated delivery.* Delivery stays at least once across a restart between creation and record. Two
  concurrently running workers, other profiles or other instances are not coordinated, and the guard's recovery rule
  assumes one worker at a time, as MV3 provides.

**Timing is read from the calendar text, never from the host** (revision 1). `DTSTART`/`DTEND` are
parsed from their own property text. A date-time is accepted only as an explicit UTC instant (`…Z`); a
floating or `TZID` value, `DURATION`, a missing `DTEND` on a timed entry, or mixed value types refuse the
entry, as do `RRULE`, `RDATE`, `EXDATE` and `RECURRENCE-ID`. The verified source writes every timed value
as `…Z` (153 of 153 timed entries in each year on 2026-12-20), so this changes no live result; it made
the reviewed exception independent of `TZ`, where a floating copy had matched on a UTC host.

**Narrow source exceptions** are recorded per manifest, never by loosening a global rule:
`curbsideLabelAliases` (Horchheimer Höhe's every LOCATION reads "Horcheimer Höhe") and
`reviewedAllDayEntries` (three Pfaffendorfer Höhe `Gelber Sack` entries published as 23:00–00:00 UTC,
each pinned by summary, the exact `LOCATION` `Pfaffendorfer Höhe`, exact instants and local date, and
corroborated by the operator's printed guide). A different instant, summary, night or place — no
`LOCATION`, a blank one, another area, the area with a qualifier or in another case — is not the reviewed
entry and still fails `timing-mode-mismatch`; the ordinary all-day rule keeps its own tolerance for
qualified labels.

**API.** The capability `validity` becomes the envelope of all editions (shape unchanged). The events
endpoint gains `coverage=complete|partial` (default `complete`) and always returns `meta.periods`, a
partition of the served range, `meta.editions`, the ordering evidence: each calendar the answer was
computed from with the retrieval its accepted state comes from, and (revision 6) `meta.basis`, which of
those calendars each day depends on. Within one reader a later `retrievedAt`
orders accepted reads of one edition. Equal clocks can disagree across readers.
`meta.retrievedAt` stays the oldest across calendars and orders nothing.
A strict request answers the problem of its own unusable days, `unavailable` before
`invalid` before not published (revision 3, finding 8; see *API error status* above). `complete` keeps the strict v1 meaning — 422 outside the envelope or
across a declared gap, and the upstream problem (502/503) unless every day was read — so an installed
AR-009 client receives either a complete answer or the error it already handles, never a 200 that is
silently missing January. Verified against frozen copies of the AR-009 validators.

**Clients** request `partial` and initially present one window as complete: the first run of read days
(`servedCoverageOf` in `schedule-format`, shared). Every other requested period is named with its days
and reason before the schedule, in all four languages, and no surface then says that nothing further
is published. The api-client refuses a response calling itself `fresh` with a `stale` period, and one
without `meta.editions`.

**Notifications** (revision 1). One notification per area and morning, built from **actions**, not from
the first collection: curbside collections share "put out this evening"; drop-offs share an action only
with the identical window and place. Category, method, presentation and action are kept apart; each
action names its own categories when there is more than one; the calculation disclosure names only the
calculated bins; two published drop-off windows are stated as two. Ordering, mode declarations and the
delivery boundary are described above (revision 2).

**Alternatives rejected.** One area per year (duplicates identity, settings and reminders, and forces
a rollover migration); a global active-year variable or a yearly provider copy (a code change every
December, and an all-or-nothing switch on a day both years matter); merging both files into one
pseudo-calendar before validation (one bad file would fail both years); and treating a later response
as authoritative over everything (a partial or older response would erase valid days).

### Phase 3 revision 8

**Decision.** The municipal adapter recognizes a UID and its revision. The provider owns
the accepted ledger, resolution of ties, cancellation, omission and reinstatement. It
decides the schedule before the API projects the requested dates. The browser decides
whether a previously observed answer can still be used. Delivery separately checks the
source day, current settings, policy, withdrawal and prior submission.

The 30 November → 1 December case explains the change. On the first read only the
2026 edition decides 30 November. On the next read the 2027 file introduces the same
UID with a higher sequence and a date in its allowed spillover. The old day's dependency
has changed. An opaque event ID can change with the date, and two independent paper
collections can coexist. Neither a type match nor the old basis can identify the move.

**Snapshot lifetime in local mode.** Each reader starts empty. Successful admission updates one
edition clock in the same process-local decision as the ledger. `meta.snapshot` may
include unconsulted and expired files. Its unique coordinates include `meta.editions`
at their exact retrievals. Membership grows only in one reader. A restart, another
replica or a retired file can remove a coordinate. Absence says nothing about
cancellation, withdrawal or which publication is newer. `meta.retrievedAt` is the
oldest contributing retrieval. Only `periods` grants coverage.

**Ordering.** Keep each day's `basis` alongside the area vector. A strict advance on
that basis can decide the day without an unrelated file. A covering advance can
invalidate dates outside the request because the dependency set itself can change.
Merely remembering an extra unconsulted file cannot resolve a tie. The web replaces
the displayed range, rejects regressions on used clocks and masks contradictions at
ties. A change to the declared envelope or zone restarts capability discovery.
The worker may revalidate once when older responses leave an active, unlinked
collection on the missing side of a split. An expired vector alone never triggers it.

**Publication order.** A newer fetch can replay an older source after restart.
Optional `meta.revisions` describes leading statements touching the request using
area-scoped opaque keys, occurrence IDs, cancellation, sequence and modification
time. For the same key a higher sequence wins, then a later modification if both
are dated. Keep incomparable leaders. Both clients use these observations only to
veto displacement, contradiction and replay. A fresh confirmation still requires
a served event. A different process ID could neither prove a later source revision nor
justify clearing this evidence. A public historical ledger or a durable backend
would exceed this phase.

**Incomplete days.** A declaring edition can be down while a neighbour explicitly
confirms a move. Its `meta.spillovers` hint never enters ordinary events or makes
the day complete. For a single-day source outage the worker can re-read the retained
span once. Only an unexpired, unambiguous cached destination with no competing
events and a linked correction can support a stale repair. Keep the original cache
deadline and both dependencies. A new hint alone grants nothing.

Deploy the API first. Older readers ignore the additive fields. Older producers with
`editions` and optional `basis` still work, with coarser evidence. No client can
recover an unseen cancellation or a lost source relationship after both histories
are gone. The durable reader below addresses replay across API processes.

**Storage and delivery.** A normal admission writes one complete record. An area withdrawal
synchronously changes the epoch, discards pending and expanded state, then serializes a
fresh identity to record and guard. Each write is attempted separately if the combined
operation fails. No transaction between keys, settings or notifications is assumed.
After a wait an obsolete completion cannot install pending state, clear the new withdrawal
or deliver. The serialized withdrawal also retires any pending state when its turn arrives.

Restore and recovery resolve the same pair. A history must follow the effective barrier.
A complete decision can name an opposite barrier it superseded, so failed cleanup cannot
undo a successful recovery. A one-sided merge is marked detached. Unlinked positives
cannot cross a withdrawal. A failed record write keeps the joined decision in memory
and attempts the guard. On read failure retry once per item, preserve evidence on the
readable side and fail the caller closed. If no safe merge can be saved, attempt a blind
quarantine on both items with a non-presentable ordering floor. A durable quarantine can
lose availability. If all protection writes fail, only this worker knows of the decision.
The existing final settings and morning checks apply to official and household instructions.
The popup describes a local refusal as an inability to verify the affected dates.

A shared occurrence ID on two live dates installs vetoes from each participant on both
dates before compaction or expiry can erase either form. An opaque summary never supplies
an event. Keep at most eight witnesses and eight guard components. A 256 KiB serialized
knowledge limit also bounds different contradictory forms at one retrieval. On overflow
withhold the history and retain the maximum retrieval time as a floor. A recovered day must advance every
clock in its basis beyond that floor. The floor still applies to other days. Retain
revision vetoes if they fit within the bound.

**Browsing.** The initial request still ends at the earlier of today plus 90 source-local
calendar days and the published horizon. A control advances its requested end by up to
90 days and re-reads from the original start. `complete` retains the 366-day limit.
`partial` permits a covering request inside declared validity, with unknown areas and
out-of-envelope ranges refused before source reads. If the first window fails with a source
or coverage problem and another published year lies beyond it, the foreground may try
one covering read. A network failure alone triggers no such search.

The initial view uses the first confirmed run. An expanded view can span gaps, listing
only confirmed runs, naming gaps and excluding local household calculations in them.
A failed expansion can be retried. Selection changes supersede pending work. The worker
keeps only the latest expanded view in memory for comparisons. Ordinary persistence of
a successful expansion retains the initial 91 days, ordering evidence and unresolved
claims. A new source day starts a new initial window. Background reminders do not page
through the calendar. No source pin, human review
date, database or scheduled refresh changes in this decision.

### Phase 4 durable source storage

**Decision.** Keep the approved provider ledger and add an explicit PostgreSQL authority.
The ordinary development mode continues to retrieve a requested area on demand. A configured
persistent API reads only the database. Phase 4 includes manual operations and isolated verification.
The [storage runbook](../deployment/source-storage.md) describes roles, configuration, migration,
initial population, recovery and retention. There is no scheduled execution or activation here.

**Scope and representation.** One aggregate spans a provider and service area across all editions.
The shared rule documents have a separate provider scope. There is no ordering dependency between
independent areas or between municipal collections and approved household transcriptions.
Use the Node `pg` driver in the API workspace and explicit, checksum-pinned SQL migrations.
An immutable `ar_source.publication` holds normalized JSONB, its canonical fingerprint and change
reasons. Retain the current file statements and events, edition declarations, non-dominated UID
decisions and per-edition revision ceilings. Current files establish present attestation. Leaders
and ceilings prevent reversion after an omission or replay. Restore and validate the maps
before projecting the same `reconcileEditions` decision used locally. Keep prior versions indefinitely.

Every completed publication attempt appends an `observation` generation referencing the resulting
version, nullable only before first acceptance. It holds per-resource attempts, outcomes, content
hashes, full-check and ordering clocks, accepted validators, pending review and next due times.
A successful unchanged check advances verification. A semantic change also increments the version.
Rejected candidates retain prior validators and evidence. Conditional ICS requests require the
accepted whole file and exact final target. Disable them after failure, partial admission or review.
Retry an inapplicable 304 unconditionally once. Check household resources from bytes each time.
A confirmed mismatch survives an outage. Only reviewed declarations provide rule contents and
human dates. Changed pins require an explicit reviewed transition.

**Reviewed releases.** Stable keys are provider, scope and edition ID. A catalogue or household
release has an independent increasing serial in the API registration. Review and bump it with
changes to the inputs. A refresh activates the reviewed definition under the publication lock.
Migration 002 adds an append-only `declaration` relation keyed by provider, scope and serial,
linked to the first observation of that revision. It records the reason, canonical hash and
calendar manifests with mapping hash, or the page and hash of the full household transcription
and pins already held in the linked version. A different definition at the same serial and any
lower serial cannot write. There is no operator-supplied definition or downgrade flag.

Keep eligibility separate from history. Calendar files retain their original manifest and ledger
even when the active declaration retires them. Only compatible current resources can support a
read, a patch or conditional retrieval. Name and attribution are display fields. Other manifest
changes and mapping changes require a whole-file check. A reintroduced file inherits only its
ordering floor and the ledger constraints. Calendar metadata and retirement can advance the
declaration without changing the municipal version. Report the first covering edition’s credit
in the single v1 attribution and order revision evidence deterministically in both modes.

Readers project the compatible intersection of the active and registered calendars. Unknown
files cannot extend the reader’s horizon. A missing deciding edition still prevents an unsupported
claim. Household readers use the validated committed set as a unit so that a rollback cannot
mix rules, overlapping replacement authorities and verification results. A changed transcription
is a new household version. Recheck all documents from bytes and keep prior accepted verification
history only for materially equal inputs. A reviewed announcement date changes no source pin.
No release advances a verification timestamp without a corresponding successful check.

An exact schema 001 is readable during the bridge rollout. Its accepted manifests and rules
identify legacy inputs, with the original normalization mapping pinned in the registration.
Require 002 for writes and CLI operations. Drain the original binary before migration. Rollback
afterwards requires a 002-aware reader. Release rollback never rewinds durable authority.

**Authority.** Scope by provider, area, edition, UID and normalized occurrences. A type or date
alone cannot identify a move. A positive patch overlays statements on a verified base and leaves
the full-check deadline intact. A rolling period has its own edition even at a reused URL. Only a
trusted adapter with an exact interval, categories and a stronger comparable revision can authorize
retirement by omission, including an empty interval. The registered annual ICS files lack that
authority. Reject an empty annual file, preserve unresolved omissions as invalid days and accept
explicitly ordered cancellations and reinstatements. Keep the approved handling of contradictory
identities, uncovered periods and spillovers. No retention timer resolves a dispute.

**Atomicity.** Plan outside the transaction. Publication takes a shared migration lock, validates
schema history, then obtains a transaction advisory lock on the aggregate. A subsequent READ COMMITTED
statement compares the latest observation generation with the planning base, even after an unchanged
or failed check. Discard a losing plan and retrieve again. Insert the optional new publication and
the observation and any declaration activation in one transaction. One joined SQL statement gives the API one committed view.
Disconnect rolls back incomplete work and releases locks. A lost commit acknowledgement requires a
status read. No lease, in-process mutex or distributed scheduler is required for correctness.

**Client contract.** The durable source revision order remains SEQUENCE then comparable
LAST-MODIFIED. Observation generation orders work. Optional `meta.publication.version` identifies
the area's semantic content in this database history. A check can advance `meta.snapshot` without
changing that version. Snapshot timestamps advance strictly per edition, with a logical millisecond
for ties. The oldest actual contributing full check supplies `meta.retrievedAt`. Each
`meta.publication.checks` entry supplies the full-check time for one coordinate. `basis` determines
which checks bound each day. Retain the six-hour fresh and seven-day stale calendar limits.
The extension also checks these limits on restore and refreshes a durable positive before an alarm.
A database reader cannot initiate municipal I/O. The web re-reads on expansion and discards an
older view under the existing ordering rules. No push invalidation is implied. The household reader
requires a check run within six hours and uses the request day for the legacy projection.
Phase 5 retains these deadlines.

**Alternatives.** Requiring exact running-code equality stranded populated scopes across ordinary
releases. Blind replacement could let a rollback revive retired files or authorize changed
evidence. Keeping declaration history separate avoids treating a metadata edit as a fresh
municipal publication. A destructive rebuild would lose the very replay barriers storage protects.
A process identifier or longer browser TTL cannot restore an unseen correction.
A second SQL reconciliation engine would duplicate revision, spillover and contradiction rules.
Replaying every raw download on each read would couple response cost and interpretation to history.
A relational key per version with a validated bounded-scope aggregate keeps reads independent of
the number of prior publications at the cost of rewriting the area's normalized state when it
changes. A large ORM, worker service, queue and vendor API add no required capability here.

## Phase 5 scheduled refresh

The workflow supplies opportunities. The backend decides eligibility. Annual discovery runs
every seven civil days, accelerated to daily inside a recurring provider window and whenever
any required scope has no fresh coverage today or its first continuous stretch ends within
60 days. Each check starts from the last successful verification in the configured time zone.
A deadline saved last week cannot suppress entry into a faster window. Press, rule index and
transition checks are daily. Existing official editions and household attestations keep the
six-hour API constraint. Phase 6 supersedes the initial four-hour trigger interval.

The Node adapter verifies the municipal component, count, pages, area, year and reviewed
path together. An index and a child are different representations. A valid index can reveal
a review candidate without verifying any calendar. A new approved edition needs an
unambiguous match for first scheduled admission. A disappearance alone does not cancel
a registered file. An explicit identity conflict blocks automatic refresh of that edition until
a positive match. Files can share a path across years without sharing identity or validators.
No URL inferred from a title is fetched. The human review date and transcription pins never
advance from retrieval. Guide links and transition text are change detectors only.

Run the Phase 4 planners once per eligible scope. The same code compares a dry run and
prepares a publication. Keep failed attempts, pending evidence, validated representations,
reviewed activations and semantic publication versions separate. Migration 003 adds
append-only discovery generations and paired run records. Resource retry and check times
commit in the observation transaction. A PostgreSQL session lock covers competing manual
and scheduled publishers. A shared migration lock excludes schema changes. HTTP never
holds a transaction open. Generation, source revision and declaration fences still apply
if the session dies. A later opportunity inspects committed state once. Never replay a
backlog of ticks. See [operations](../deployment/source-refresh.md).

A browser alarm, public endpoint or web process timer depends on user activity or API
uptime. An Actions concurrency group cannot serialize an operator's local process.
A second publication service or a queue would duplicate the existing domain and database
fences. Treating a new URL as authority would bypass the reviewed coverage, identity and
delivery constraints.

## Phase 6 reliability and operating boundaries

Use two-hour UTC opportunities. A household group becomes due after 90 minutes so a
small start-time variation does not skip the next slot. A missed slot normally means four
hours between successes. Keep calendars at about six passes per day by making them due
after three hours. They have a bounded stale fallback. Check a reviewed but unlisted new
binding again at 90 minutes, subject to backoff. The normal annual and daily policy still
uses civil dates. Increasing the TTL would misrepresent evidence. Fetching every resource
on every trigger would roughly double the dominant calendar traffic. Cap local exponential
backoff for this provider at 90 minutes including jitter. Preserve later upstream deadlines.
A long outage still expires the evidence. There is no catch-up loop.

A duplicate of the same identity cannot admit a new calendar. By itself it provides no
conflicting evidence against an already admitted one. Competing locations and different
identities at a path remain blocking. A period, list label and title do not establish all the
published streams, location aliases or exceptional delivery times. All 34 current files for
2027 have the same calendar name. Keep the reviewed declaration as the authority for a
new scope. Never use per-file date extrema as a coverage claim.

Normalize Unicode dash typography before parsing a spaced title separator. Keep the
declared location, year, area, media type and conflict checks. Inspect linked press pages
and the archive under the municipal origin. Recognize the deferred navigation tile by its
component path and exact destination. Hidden articles and templates remain outside the
evidence boundary. Keep unresolved
decisions by dated slug, with the path and digest of visible content and references.
Editorial attention after a successful check is distinct from a failed crawl or an actual
rule mismatch. A person must reconcile material changes before approving a notice.
No date or transcription advances automatically.

The owner approved twelve notices through 2026-12-19 for both Koblenz editions
([decision register](../tasks/AR-010-automated-source-refresh.md#owner-decisions-on-municipal-announcements)).
Household declaration 2 changes the human review date. This alone gives no new
verification time or authority to change a collection. Recheck each article by
stable slug, Berlin publication day and full digest of visible content and links.
Moving into the archive preserves identity. An explicit conflicting day blocks a
match. When the listing omits the day, retain the recorded day for a known slug.

Filtering only by date would hide backdated insertions, including on an empty
database. Bound the old period exclusion to its 76 known day/slug pairs through
2026-09-23. These have no individual content approvals. They cannot resolve a
pending issue. Unknown identities require review regardless of date. Without
individual digests the old exclusion cannot detect a body-only change to one of
those 76 articles.

### Phase 6 revision 1 household eligibility

Extend ADR 0007's local weekday premise. The operator's
[Christmas notice](https://servicebetrieb.koblenz.de/presse/2026-12-15-vorverlegung-mo-fr-reviere-der-leerung-der-biotonnen-wegen-weihnachten/)
also affects residual waste where operational constraints prevented installation of a
brown bin. A weekday or district cannot identify that case. No full alternative calendar
was established. Ask about bin availability without an address, a default or a network
request. The shared two-bin calculator accepts only explicit `both` with a confirmed
weekday. Each application checks the provider and area binding before requesting rules.
Grey-only, unsure, missing or malformed answers grant no calculated collections.
The official stream, delivery policy, API and municipal provenance are unchanged.

Web setup v2 and extension settings v5 retain the v1 and v4 weekdays respectively,
with a null profile. A failed migration write leaves the same safe interpretation on
the next read. Earlier extension migrations still start without household data. A stale
draft must match both saved answers. Under the cache hold, serialize the last settings
read and notification invocation with writes. If eligibility was withdrawn, rebuild from
official events alone. A newly eligible weekday supersedes the whole run because a
different bin may now be due. Release the queue before waiting for browser acknowledgement.
No popup warning can enforce the background alarm. A server profile would collect
unnecessary user data.

### Phase 6 revision 1 database reads

Keep `/health` independent of storage. Use the non-cacheable operational `/ready` as
a separate release check. Verify the migration history, reader access, scoped heads and
a usable projection without downloading anything. A degraded source alone should not
cause a hosting restart. Preserve the v1 contract and explicit local mode.

A cached response could outlive a cancellation or a household verification. Instead
read each provider/scope pair in one SQL snapshot. Freeze each slice before
dispatch. Reuse an immutable decoded ledger only when PostgreSQL confirms the schema,
generation, publication fingerprint and completion time in that statement. A caller
arriving after dispatch waits for a new snapshot. One statement at a time prevents
a delayed result from replacing a newer hint. This adds no cache visibility interval.
A commit racing a read can still occur after its snapshot.
A declaration activation, failure or verification always advances generation.
Recompute the requested range and age for each caller. Never fall back to a hint
on failure. Bound memory, admission and probe traffic per API process independently
of forwarded addresses. Keep liveness free of database work.

**F3 follow-up.** A single cold statement transferring all area ledgers can time
out before any row is usable. Bound each schedule statement to six full publications,
roughly 0.6 MB for the measured two-edition workload. This leaves transfer margin
at 0.8 MB/s under the existing limits. Independent scopes can use different
snapshots. Keep an area and all its editions together. Never merge fields from
different publications. Check additional resident keys conditionally. If a
fingerprint changed, keep the caller's place and read a complete head under a
new snapshot. An unchanged fingerprint can reuse the validated immutable state
with new observation metadata, subject to the same fingerprint and schema checks.

Keep hints until capacity eviction or process exit. Source policy determines
evidence age independently of the identity of an immutable publication.
No responses are cached. This avoids synchronized refetches after idle periods.
We accept more dispatches for a cold burst to bound correlated failure. Larger
timeouts, extra connections and timeout-driven replay would keep the large transfer.
Persisting a second compressed projection would add migration and integrity costs
without bounding fan-out. Reassess the six-scope limit with measured ledger growth.

Charge the database dispatch, rather than charging each synchronized user for a
conditional check. A larger per-request burst would still lose legitimate reminders,
and a shared response TTL could conceal a cancellation. A bounded waiting group
absorbs ordinary peaks without extra infrastructure. Expose saturation separately
from database failure and source problems. See [read limits](../deployment/source-storage.md#schedule-read-limits).

Before recording a morning, the worker can spend one brief recovery attempt on
transient service failure, one fresh decision on gained eligibility and one on day
rollover. Release locks before re-entry. Re-read the current settings and schedule,
including durable cancellations. A withdrawn profile removes only calculated bins.
Do not consume the morning with a stale official-only decision when household
confirmation is gained in flight. Once submitted, a later edit cannot create another
notification for that morning.

Maintenance uses existing schema 003 and the migration role under the migration and
publisher fences. A dry run is read-only. Keep semantic versions, declarations, discovery,
failures, reviews, changes of evidence and latest ordering witnesses. Only consecutive
equivalent clean observations within one UTC day and old uneventful paired triggers are
eligible. An advisory count alone can expire with a pair because discovery owns the
complete item history independently of the trigger. A time-only TTL or cascading deletion could remove replay protection. Never
schedule this operation. See the [retention procedure](../deployment/source-storage.md#maintenance).

## Consequences

- Two years can be served, checked and withheld independently. The 2026 publication of 2027 no longer
  takes 2026 down, and the 53-week inversion is represented as data rather than inferred.
- Adding a year requires new evidence and a new edition — a transcription, its digests, its coverage,
  and the approved publication with its digest — and no change to the calculation, the controllers or
  the UI. It is deliberately **not** extrapolation.
- Any change to an approved publication on the page, harmless or not, withholds that year until a
  person reviews it and records a new approval. That is a deliberate trade of availability for never
  serving a superseded rule as current, and the official ICS calendars are unaffected by it.
- A year is verified on publications, not on scattered evidence: each publication the page opens for
  it must be complete on its own, so an operator who reopens a year's publication for a partial
  restatement withholds that year until review, and an archived copy never stands in for a current one.
- Surfaces must disclose per edition: one source link per year — in the popup as well as on the website
  — the earliest hand reading, and the **specific period** withheld or uncovered, named by its days,
  rather than a single undated verdict beside a list that still has dates in it.
- v1 carries a deprecated single-edition projection until the AR-009 clients are retired. It is the
  price of not breaking installed software, and it is one projection rather than a parallel contract.
- The deployed pilot still reads on demand. Operators remain responsible for the December
  window until persistent storage, supervised scheduling and production activation are approved.
- A revision series costs storage and adds a migration, and buys the one thing on-demand reading cannot
  give: the ability to say what changed, when, and to go back.
