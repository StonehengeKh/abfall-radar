# ADR 0008: Source editions, and automated refresh across a year boundary

- Status: **Proposed**
- Date: 2026-12-17
- Task: [AR-010](../tasks/AR-010-automated-source-refresh.md)
- Relates to: [ADR 0007](0007-calculated-household-collections.md) (calculated household collections),
  [ADR 0003](0003-official-schedule-ingestion.md) (official ingestion),
  [ADR 0002](0002-shared-http-api.md) (the API contract)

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

### Refresh is scheduled, durable, and additive

The parts below are the **intended architecture**. What of it exists today is stated in AR-010; nothing
here should be read as describing shipped behaviour.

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
- Scheduled refresh requires persistent storage before it can be trusted in production; until then the
  product reads sources on demand and the December window is a documented human responsibility.
- A revision series costs storage and adds a migration, and buys the one thing on-demand reading cannot
  give: the ability to say what changed, when, and to go back.
