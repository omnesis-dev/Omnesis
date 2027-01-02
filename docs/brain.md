# The Omnesis Brain — operating guide

The Brain maintains evidence-backed understanding: project and topic wikis,
tracked outcomes (loops), document and person annotations, a time index, and
observations for the morning brief. A compact **root wiki** provides current orientation to agent runs.
These records are synthesis, not independent evidence.

The answering agent can open indexed knowledge pages through its ordinary document
fetch tools, including `wiki:<pageId>` links. Reads include bounded claim evidence
pointers and separate navigation links, with document IDs that can be fetched for
verification. Unavailable or obsolete projections fall back to search. Restricted
source grants do not receive this context overlay.

A document annotation should add context established across sources or substantially
compress a long substantive document. Restating a short source, its title, or its
boilerplate does not earn another record. Useful compression can preserve material
outcomes while omitting routine detail; neither a second source nor every detail is
required. Material assessment periods, measurement bases and conditions remain
part of the relevant assertion. Source record and synthesis-maintenance timestamps
do not establish when a fact applied or make a historical estimate current. Person annotations describe useful person-specific context, such as roles,
relationships, preferences or standing responsibilities; a one-off event or message
summary merely involving someone belongs with its source or topic instead. One
explicit source can establish a useful person fact. Time-index entries serve separate
retrieval needs. Each active person profile defaults to 20 facts and 4000 characters,
configured by `brain.annotations.personProfile.maxFacts` and `maxCharacters`. Read
all `annotation_search` person pages before adding or changing facts. The agent
compares the whole profile, retaining useful facts and consolidating redundant
observations; it does not keep only the first page or append one note per source.
Meaningful person replacements and revisions pass a value check against the proposed
final profile and the predecessors they replace. Useful supported scope should survive;
explicitly removing trivial, duplicate or outdated detail is allowed. A rejected proposal
leaves the predecessor intact. Identical already-verified replacements return the existing
fact without adding history or spending another judgement. Profile read receipts bind
source versions as well as the live facts.
Explicit confidence-only revisions still re-verify standing evidence and refresh
verification timestamps; replaying unchanged prose does not request re-verification.

`annotate_person.supersedes` accepts one predecessor or an array for atomic
many-to-one replacement with evidence retained. Legacy oversized profiles can
shrink without first fitting the new budget. Synthesized person facts require all
supporting evidence; loss of one support invalidates the claim. The record check
evaluates document added value and person-profile placement using bounded source context; its ledger retains redacted context metadata rather
than additional copies of supporting source text. The check runs after drafting,
so its token benefit is downstream; the preflight discovery gate avoids whole runs.

The autonomous Brain is experimental and unstable. Enable
`OMNESIS_EXPERIMENTAL=1`, turn on Brain in **Settings → Omnesis Lab**, and configure a reachable Agent model or Brain agent override to
start it. All three are required for autonomous work. Tasks is an independent Lab opt-in: task suggestions and updates require both; the Brain runs without task tools or instructions when Tasks is off. Settings labels this experimental role
**Brain agent**; its internal key remains `background-agent`. Chat and Tell Omnesis
notes instead share the ordinary `agent` assignment. Each note gets a separate
bounded session and needs no open chat. Brain agent and the entailment verifier each follow Agent unless explicitly overridden. An override never changes chat or note processing. Evidence invalidation
and privacy cleanup continue when autonomous synthesis is stopped.

### Finding originals from a question

When a stored original has a valid source update time with a time zone,
the read returns `sourceUpdatedAt` separately from `updatedAt`, the local
write time. A provider can use a fallback such as creation time when it
cannot observe edits. Neither field proves an edit or when a planned
event happens.

For an owner conversation the gateway runs page matching and profile selection
on a reader worker with one shared 200 ms deadline. After cancellation,
optional lookups stop between queries. A running SQL statement can finish.
Title matching inspects up to 1,000 recent index entries to find 500 projected
titles. A visibility check reaching over 4,096 dependency rows withholds its
optional hints. Full directory and page reads retain their own limits.
An unavailable hint stays
out of the turn. If an erasure races the lookup, optional context is discarded
before model dispatch, even after an immediate restore. Disabling Tasks also
drops the affected page hint. Existing conversation history is outside this
per-turn check. Direct name matches keep priority. Distinct exact titles
come before additional pages sharing the same opening words. Only the words
used for those matches leave the pool of clues for other pages. With the Brain
enabled, remaining distinctive claim terms can also surface up to two possible
pages, including pages beyond the newest 500. This allows a comparison to find
a second subject even when only one is named exactly. A single uncommon
indexed term can also lead to an older heading made up of that term and
short words. The question must contain the entire heading or title. At
most 24 query terms can each nominate four short titles for this check.
A pending index entry or an outdated projection cannot supply this hint.
If lookup fails, ordinary search remains available.

A backup retains pages and their citations. Desktop restore queues fresh lookup
entries from these records. Seeded clones regenerate the index on first boot.
Neither path imports hashed terms, pending tickets or earlier routing verdicts.
For a still-current challenge to an assertion, the copied claim loses its
verification. The destination reconstructs a pending check from the surviving
source and page, so rechecking old evidence during an unrelated edit cannot
clear the challenge. The page becomes due for review. A temporarily hidden
source or superseded statement can return. Its pending check stays tied to
the original statement revision, even if the page temporarily dropped the claim. With the
Brain enabled, unconsidered changes can enter intake again. Suggestions can
be incomplete until the Brain processes the local queue.

Desktop restore also keeps a copied task or note from bypassing its
pending correction. For matching, readable owners it reconstructs the
checks that hold an out-of-date knowledge record and its dependent facts
for review. A lost citation can already require review before the first
record exists. Restoring that check keeps it out of morning suggestions.
A task archived before its first sync also keeps the pending update
that lets the Brain index it as history. The scan for older tasks
only visits open tasks.
Deletion requests, transaction guards and queue history are never replayed.
A restore cannot recover a pending change that a previous restore already
discarded. A receiving library with a recognized earlier schema needs an
upgrade first. A backup missing a column its own migrations say it added
fails the schema check, including during preview.

When the owner explicitly requests a summary from memory alone or forbids
tools, Ask can describe the supplied context as a partial view. The instructions
distinguish overview excerpts and short-term highlights from page titles, which
only suggest possible topics. A request to rely only on the current message
still withholds optional context. Ordinary factual questions keep the independent
search and original-record checks. This distinction changes no read permissions.

In Ask, `knowledge_recall` shows one temporary activity with a brain outline.
The card cycles through returned passages, or through search hits in survey
mode. Unopened alternatives and retry identifiers stay off the card. Reopening
the conversation restores the answer and its citations without replaying the
activity. The stored tool history remains available for inspection.

With the Brain enabled and knowledge reads allowed, the owner's chat can call
`knowledge_recall` with a question, up to two short search phrases and a read
limit. The tool uses the same clock as the owner’s prompt, including on a new
turn after local midnight. For a broad question the prompt starts from the
life overview. For precise facts it can use originals opened this turn, batch known
document IDs or use this tool when it lacks those IDs. The tool searches
the originals through the ordinary search port,
can follow reference numbers from the leading results and reads candidates
through `fetch_many`. From up to three leading hits the reader can follow
resolved replies, revisions, thread, event and containment links one step.
Where capacity remains, two documents cited together by one current wiki
claim can lead to one another. The reverse lookup counts only supporting
references against its four-row limit, so newer background links cannot
displace a witness. This lookup ignores page prose, nested and
sibling claims, and any group with inaccessible, stale or generated support.
An unverified grouping is useful only for locating originals. Every original
still goes through the ordinary access and version checks.
It offers up to four structural pointers per hit within a separate 150 ms
limit. A fifth pointer can complete a joint claim with up to six originals.
When multiple searches compete for the last read, the selector can exchange
a weak match for the missing member of one such group. It preserves complete
groups and does not require every alternative for an `any` claim. A repeated
pointer adds no independent corroboration. A one-word lookup can lead to a
reference-number search when the word is the entire remaining title.
On an initial direct read with at least three slots, the reader can also
follow a name, quoted phrase or identifier in a short original into the
local title index. For example, a reservation names a club, a loan slip
from that club gives a collection code, and the release instructions
carry that code. The reader can follow the second label in the same
150 ms budget. It keeps a unique winning path only when the whole path
fits and adds a missing question term. It protects direct references,
subject coverage and existing proof groups. The extra labels stay out
of semantic search. These matches locate records. They do not establish
that the records are about the same thing.

A direct lookup for one question can also use a page to find a second
original. It needs a full six-record batch, no supplied prior IDs, no
previews or question codes, and no other relationship or matching
reference pair. Only the winning record can suggest a topic. It must support a single claim on one
current, readable wiki with a current projection and no pending cue
work. A current unresolved correction from a different record closes
this route. The same applies to more than 24 pending or conditional
links, counting older versions toward that limit. That wiki must
contain two to 24 independent verified statements,
each with a distinct original and no time, attribution or other
qualifiers. Of the six best matching statements, one must point to
the winner and another must match at least two question terms.
The latter can supply one missing original within the automatic
read limit in place of a weak tail match. Keep the first four reads,
the search winner, coded references and strong page matches already
chosen. A known duplicate passage cannot take the place of a distinct
record. Both the page and all its originals are checked before using
the route and again before delivery. Recheck the size of the proposed
read as well. A metadata edit can change its cost. A page that changed can
no longer justify that choice. Only the original records reach the
agent and count as reads. See the [paired evaluation](../evals/brain-life/sections/NEIGHBORS.md).

With a single question and four or more slots on the first direct
lookup, two closely matched titles can each point to an untitled
answer. If the title lookup found no path, the reader can check two
distinct reference numbers in up to 16 original hits. Each number
must occur once per participant. The reader uses the same allowance
of 21 local body checks, each at most 2,048 bytes. It declines the
comparison if it cannot check the window. For each reference it also
requires just the expected two chunk matches in the active keyword
index. This check stops at a third match. An unrelated number may
suppress the comparison. Recently arrived material might still be
waiting for indexing.

A question naming a reference or a distinctive phrase in one title
and description can favor that pair, leaving the competing detail
unopened if other protections permit. A partial choice can block the
shortcut. For an ambiguous question, the whole group of four must
fit. The reader rechecks the candidate window and both indexed pairs
before publishing a changed selection. No inferred link is stored.
An unopened preview can still show a competing value. Chat has to
verify the original before citing it.

For multiple searches, each distinct subject gets a witness if available.
The selector gives repeated high rankings more weight, protects matching
reference numbers and can recover leading results for the entire question
if the individual phrases crowd them out. Follow-ups can return fewer
documents when the only new matches are weak. With three independent searches,
a much later record can break a near tie in the last two reads. A timestamp
never establishes that a statement is correct. The selector skips this
adjustment for recognized dates (including a day and named month), historical
phrasing and reference numbers. A conflicting month or weekday stops a
time-based replacement. A reply that omits a label can still break a tie.
A reference search that finds only the seed
leaves ordinary lead protections in place. When showing alternative leads,
the agent can still see an unopened exact match among the previews.

In a first selection with at least five reads, the gateway can recover a
recent connection among the top sixteen results. The incoming hit must
share a question term and two more distinctive words with the same leading
record from the past four weeks. It must have stronger links than the
record it would replace. Age contributes at most sixteen rank positions
and half that at fourteen days. The first three picks, the first result
for each subject and the first two whole-question hits are protected.
A candidate supported by multiple searches can be displaced only if
the new one beat it on one of those searches. This step protects joint
support groups and skips explicit references, recognized historical queries
and follow-up reads. A named month or weekday on its own can identify an
event. The new hit has to match those labels. A full month name can match
across languages. Dates alone cannot supply the two clues. This can change one
choice without another lookup or a larger reading budget.

The collector can publish a `messageReply` description for existing messages.
The gateway reads it at lookup time for both routing and owner recall. Gmail,
IMAP and Maildir declare their own fields. A missing declaration leaves
ordinary thread links available. A match requires exact stored identifiers
in the same source, provider, device stream and thread. It uses only the
primary part and omits known drafts, ambiguous identifiers and threads above
32 indexed documents. No backfill or stored edge is needed. Missing headers,
truncated identifiers and unmarked drafts limit what this can establish.
These hints carry no citation authority.

In ordinary owner chat the model should send a short provisional answer
as soon as the Brain offers a useful, unambiguous clue. It should preserve
the degree of uncertainty, name the Brain and continue in the same turn.
The final answer to a document question calls for an independent
`search_many` with the user's clues whether the Brain is on or off.
The model can add separate searches using a name, code or adjacent subject
from a page. It should inspect decisive originals, check later replies and
explain any correction. Explicit source limits still apply.

The session also checks the order of tools. In an eligible owner turn with
the Brain and search available, opening an automatic source passage, using
recall or reading a maintained page activates a citation check. An attempt
to annotate before an independent search returns `original_search_required`
without recording citations or accepting the proposed final answer.
While the check is pending, search uses the same scope as a turn with
the Brain off. Maintained pages and loop projections cannot crowd out a
record before ranking. Prior conversations remain searchable.
A completed search in this turn counts even if it came first or found
nothing. If every match came from a maintained page or loop, the agent
must search again. A recall survey, an entirely failed batch or a previous
turn's search cannot satisfy the check. It grants no read authority. The model
still chooses the queries and controls free text, including the early
update and uncited replies. Recognized requests to omit owner context
skip this extra check.

For a comparison or a change of plan, `includeLeads: true` can put up
to eight other records beside the direct reads. These unopened hits share
4,000 serialized characters including any local time labels. On a first
direct lookup with four or more slots, a multiword name and a separate
single keyword in the question can also run together as quoted phrases.
Only results showing both clues join the original rankings. If that extra
query fails, the independent results remain available. The same page cues
used in a survey can suggest originals cited by a matching claim, even
when the searches miss. A lead alone takes no direct read slot.
A failed automatic read can also return a `retryDocumentId`.
When shrinking a large result the host first fits the same number of bodies,
then fits short retry IDs and as many unopened previews as still fit.
Neither exposure authorizes a citation. A reply that reuses an earlier
turn's recall result, preview or retry ID must open the original again.
The check follows retained conversation history across restarts. A failed
batch reserves no new records. Concurrent results with a duplicated call
ID retain the stricter read requirement until the group has closed.

For uncertain identities or chains of conditions, `survey: true` takes
precedence over `includeLeads` and returns
up to 24 short search hits within 12,000 serialized characters. The order
starts with the default picks and fills from the separate rankings. This
mode grants no citation receipts. The gateway renews the metadata and
takes the passage from the current original after checking its visibility.
For a long preview the gateway compares up to 24 possible starts near the
search match and at the ends of the record. It favours distinct query terms,
using numbers and amounts to break ties. The result is at most 192 characters
of source text. Once a record appears in a survey, citing it during that
turn requires a delivered read of the original. This includes notes without
a quote and exact matches in the preview. An earlier read in the same turn
still counts if it covers the quotation and remains current. The gateway
reserves these checks for the entire displayed list before returning it.
A turn can protect 256 distinct records this way, including its other
guarded reads. At capacity the survey returns an error.
Automatic original lookups skip invalid metadata, metadata above 16 KiB or
titles above 4 KiB. Ordinary authorized search and document reads remain
available for those records.

A survey can also find up to six originals through two current pages.
A page can match the question directly or cite a leading search hit. In
the latter case up to three eligible assertions on that page can supply
a phrase for matching its other assertions. For example, a dispatch can
name an object whose packing instructions are in a different record.
The query stays inside that page. A pending index update, missing evidence
or stale claim closes that path. Distinct primary records are the only
results. No page text, link reason or citation permission travels with them.
For a long shortlist the gateway also gives a small ranking bonus to hits
that share uncommon words with leading results. It ignores words already
in the question or search phrases. These adjustments make no additional
searches and leave the direct read ranking alone. A record over 16 KiB
can return only metadata. The agent chooses which originals to open together
with `fetch_many`. The extra round can save full reads and adds latency.

The automatic batch skips a record above 128 KiB of stored text, metadata
and title. An error in its slot names the large record for an explicit
`fetch_many` read. The other records can still be delivered. No unread
body receives a citation receipt. The batch omits generated memory overlays
and image descriptions. When Image Understanding replaces a device description,
previews and automatic reads use the same visible text as an explicit fetch.
Only an explicit fetch can supply the new description alongside the body.
If a selected record changes version or becomes unavailable during the read,
the batch withholds both text and
citation receipts. This preserves the session's citation checks, including
the exact-quote requirement for partial reads. A quotation from a recalled
record must match the version and passage read in this turn. Follow-up reads
can extend that coverage. If the source changed, open it again. A search hit alone never counts
as a citation. On these owner turns, a quoted citation from ordinary search
is also checked against the current original. If the agent has already read
just part of that original, only the delivered text can support its quotation.
In owner chat with the Brain enabled, new citation cards omit the automatic
body preview, task links and annotation hints. Those remain available in
ordinary record reads. After waiting on sibling tools, the transport checks
the recall batch again before releasing text or granting a read. A pending
citation of a task or wiki page must still match its effective view when
published, even on the first turn. A clarifying question can cite a short passage that identifies
the choices without also displaying the private values elsewhere in the body.
The title, the agent’s chosen quotation and its note are still visible.
If any lookup sees an incomplete scan, the batch keeps that
warning even when another lookup finishes later. A targeted follow-up can
supply up to eight original IDs in `alreadyRead` so a missing link gets
space in the next read. After the searches finish, the gateway checks each ID
against the current source revision and a body delivered in the same turn.
A search hit, a dropped result or a newer revision leaves the record eligible.
An earlier partial read can be skipped on request. Use `fetch_many` to open
a missing passage. The first read defaults to six originals and each
invocation allows at most eight. Ordinary search and analytics remain necessary for filters,
exhaustive work, calculations and follow-up. Generated pages, tracked outcome
mirrors and the agent's own conversations are excluded as original witnesses.

Owner chat with recall available uses shorter planning, delegation and
citation instructions. It reserves the plan panel for long, complex work.
The ordinary instructions still apply to conversations without that tool.

On supported HTTP chat, Anthropic and OpenAI Responses transports, the model
can submit its final reply alongside a single `annotate_many` call in owner
chat. This saves the return trip to the model when the last step is citing
originals. The gateway requires a completed response, no separate text or other
call, a nonempty quote on every citation and a fresh check of all source
revisions read during this turn. A failure leaves the draft out of the visible
transcript and continues through the ordinary tool loop. A valid quote alone
cannot prove that the answer draws the right conclusion. Voice, research,
background runs and external callers do not get this shortcut.

A page read with `knowledge_fetch({id, question})` can instead start from a
known page. It ranks claim groups before cutting off the pointer list, keeping
enclosing context and contrary evidence together. A complete selection can
qualify current claims beyond the first 16. The gateway evaluates each claim
and its dependencies again before offering it as verified support. A dispute,
missing premise or incomplete selection requires checking the originals.
This includes a group with an enclosing paragraph that would hide a
qualification. The qualified child can still guide the lookup. The agent
must check the source before treating the group as confirmed.
For a claim with alternative sources, listing a possible correction among
the alternatives cannot resolve a challenge. Its exact revision has to
participate in the proof or receive an explicit assessment. Dropping the
witness from the proof reopens the check even if the text stays the same.
Within one authorized database read, the ordinary and question-specific
views can reuse the same page rows, claim lists, dependency lists and
source pointers. Each still has its own traversal limits, time checks and
decision about what the agent can cite. The next fetch starts again. No
original body or decision survives in a shared cache.

The life overview and short highlights can also share page inputs in
one synchronous capture. The reader inspects optional columns and tables
once per walk. It checks the original bodies and the separate time and
size limits for each view. See the [opening cost measurement](../evals/brain-life/awareness/COST.md).

The gateway retains proof digests for up to 16 focused claims per page and
64 per turn. It rechecks them together at citation time, even after an
ordinary reread. Before returning owner citations, the gateway checks the
same page view and focused proofs again. A follow-up may still cite a
current passage while its search mirror catches up, if the gateway can
reconstruct exactly the view the agent read. A new version or a revoked
proof requires a new read. These digests grant no read of a supporting document.
The historical lens always requires source checks.

On a complete current owner read, `knowledge_fetch({id, question})` can
explain why a conclusion needs another check. In `check_stale_claims`
mode, `knowledgeContext.rechecks` lists an earlier premise by `claimId`,
the action (`check_updates` or `check_dates`) and the selected claims it
`affects`. An omitted `documentId` means this page. The agent can batch
the listed pages with `fetch_many` and check the originals for updates.

When the owner asks a question about a current wiki page, a summary
can miss the words the owner remembers. In a page of independent,
undated, unattributed observations with one direct source each, the
reader can rank links by matches in titles and short originals already
opened by its proof check. A new set of three must cover every matched
word in the old three and add another. A strong match can also add one
link outside the selected claims. The link carries no proof of its own.
This skips historical reads, explicit claim links and reference codes.

When a single owner read has a transport budget, the reader tries to
keep the whole document and its support within that budget. It can omit
the extra link, omit a redundant chronology for undated observations,
or state identical qualifications once. Apply `sharedClaimFields` to
each provenance claim and `verifiedSupportScope` to every verified
statement. An omitted excerpt is the exact statement text identified
by its claim ID. Timestamps and versions stay with each original. If
the whole proof still cannot fit, the reader can return complete
groups as leads with `source_checks`. It grants no focused proof in
that case. A cut document grants no full read. See the
[owner reading study](../evals/brain-life/sections/ORIGINALS.md).

To follow one wiki premise in owner chat, copy the provenance item's
`documentId` and `targetClaimId` into `knowledge_fetch({id, claimId})`.
A page suggestion from the life overview supplies a page reference
alone. Pass the question when opening it. To see the premises of the
overview itself, open its full page and check the returned provenance.
For a recheck, use its `claimId`. Omit `question` and `editing`. An optional
`asOf` applies the usual event dates. This selects the named statement and
its enclosing claims, including their conflicting pointers, even if the
original question uses different words. The reader needs the whole group
within eight claims and 32 pointers. A missing, oversized or inaccessible
group returns unavailable without substituting nearby statements. The same
holds for a parent whose text includes separately qualified children.
Follow the child link to keep its own dates and the enclosing conditions.
A current read checks for changed premises and reports bounded rechecks
when available. Without current proof the linked claim cannot retain a
stored verification verdict.

This reads the current page. Compare `knowledgeContext.linkedClaim.currentVersion`
with the referring item's `observedVersion` before assuming the link still
means the same thing. The answer policy always requires source checks.
Only the page has been read. Follow the [timetable comparison](../evals/brain-life/sections/FOCUS.md)
for the measured limits of the shortcut.

A conclusion inherits the checks of its enclosing assertions and required
witnesses. Only the recorded witness of an alternative matters. A context
link cannot create a warning. The gateway checks all intermediate pages
against current mirrors. It considers up to 128 issue nodes and edges,
16 additional mirrors and 4,096 ancestors, then returns up to eight rows
in 2,048 bytes. The timeline may still flag a check that did not fit.
A missing pointer offers no assurance. The list never identifies the
unreviewed update or grants a read. No stored claim or schedule changes.

When a question asks for one answer, owner chat first uses earlier turns
and records to narrow the subject. If a different plausible choice would
change the answer, the agent should ask which one using short distinguishing
labels and keep the possible answers out of the question and citations.
Updates about one subject still require reconciliation. These are model
instructions. The gateway cannot guarantee that the model asks.

A turn with automatically opened originals can also cite another record,
such as an earlier chat. On a follow-up, an ordinary fetch can satisfy the
fresh-read requirement for that record. Publication rechecks its visibility,
source and revision together with the batch. This gives the record no
eligibility for automatic recall.

### Which facts reach a turn

Local chat refreshes a selection from the owner's profile for each message,
including after a conversation resumes. Spoken turns replace the opening
profile when that selection changes. This section stays outside the message
history. Background runs can also match the documents that prompted the run
and the labels in the morning calendar. A focused read considers up to 100 live
annotations. An unfocused summary examines the newest 40. Ranking can use
active secondary evidence links as well as primary sources, within the first
128 supplied document IDs. Selection applies source visibility and skips
removed sources, deleted evidence, stale records, rejected
or disputed claims and claims outside their validity interval. For an annotation
with a knowledge record, it also compares current evidence versions in the
same snapshot. A change can withdraw a fact before the background cleanup
runs. A restricted
answer uses its own authorized evidence, and background runs respect
`brain.excludedSources`.

Direct evidence matches rank first, followed by matching terms and confidence.
Remaining space can hold one directly quoted fact per kind, up to the rounded-up
square root of `maxFacts` distinct kinds. The renderer removes repeated statements
and keeps each fact and its provenance together within the fact and character
limits. A fact that did not fit can still be found by searching annotations.
Selection leaves the stored profile intact. Before editing, check the full
profile and the source of any fact the answer relies on.

## Owner note corrections

Tell Omnesis uses `agent`, independently of the Brain gate. An admin-authorized
text edit to an originally owner-captured note queues a durable revision. Identical
text queues nothing. A ten-second settling period coalesces unclaimed rapid edits;
a newer edit waits for the earlier claimed revision to settle. Each edit has its
own `note:<id>:revision:<n>` run identity. The system prompt carries previous and
current text, the exact changed span and the prior finished receipt as data, so
unchanged instructions are not new permission to repeat work. The current text
remains the owner's instruction. Changed relative dates use the trusted edit instant and
local day in the original capture's validated IANA time zone, including daylight
saving transitions; unchanged intent retains the original capture context.

The public edited entry is pending with no receipt until that revision finishes;
previous receipts remain internal context. Mutation admission checks the current
text, revision and claim at the writer boundary. An admitted older mutation may
still finish; superseded or retired handles cannot admit new work. If a prior
consequential action is uncertain or still in flight, the correction can read but
cannot perform consequential writes. Its receipt asks for review and a fresh,
separate request. Evidence/citation bookkeeping remains available. This is not an
exactly-once guarantee.

A changed-text edit by a non-admin writer atomically revokes pending work and
permanently clears the note's owner eligibility. A later admin edit cannot promote
that externally changed text; a fresh owner note is required. A same-text external
edit does not downgrade eligibility. Trusted edits while processing is disabled
preserve the last finished baseline, but are saved without later replay. Explicitly
editing an older owner note after enabling processing can act on the changed
intent. Deleting the note cascades its revision history.

Note turns share chat's memory-subject guidance and receive the current self-person
identity. Personal facts belong on that self profile; document context belongs on
the document. Without a self identity, the agent reports the fact as saved in the
note rather than claiming profile memory. Existing annotations are not backfilled.

## Note clarification conversations

A clear owner request blocked by ambiguity or missing information can deliberately
hand off to normal Agent chat with the Note-only `continue_in_chat` tool. It takes
a plain question and context, without choice-button arguments. Note turns omit
chat-only presentation tools and prompting; the subsequent reply uses the ordinary
chat prompt and tools. The original note remains saved. The note turn creates a durable conversation with a `note` origin carrying the note ID, revision
and run ID; the original request and assistant question remain visible. Only after
the conversation is saved does the completed note receipt expose `conversationId`.
The receipt links to the existing conversation route; clients never create a second
thread. A proactive conversation notification brings the owner back. Their reply
uses normal Agent tools with the preserved context. Ordinary actionable notes stay
asynchronous. A Note turn never waits for an inline answer; the explicit handoff
ends that turn, and any answer arrives as a later normal chat turn.

## Changes and maintenance

Source writes record a durable change and invalidate affected evidence without
calling a model. Invalidated claims remain visibly stale until maintenance.
Knowledge maintenance consumes the journal directly. It does not request
pre-update document bodies, buffer in-memory wakes or start a second drain
task. Event-driven checks of temporal evidence still run on the committed
document. A standalone queue without knowledge maintenance keeps its
event-driven diff subscriber.

A source deletion never deletes Brain artifacts; everything built on it goes
stale and is reviewed. A deletion is a change like an edit, whatever caused it:
a sync tombstone, a snapshot-absence sweep, a source removal, a retention pass
or an explicit delete. In the same transaction the document is tombstoned
(`knowledge_source_revisions.deleted=1`), so it can never be read or newly
cited again, and its own evidence passages, outcome assessments, unpublished
candidates and organization cohorts are removed. Knowledge derived from it is
never deleted or scrubbed: the bounded cascade walks only the direct,
non-navigational dependents of the source, as for an edit, marks the claims that
relied on it stale and the pages stale, and queues them for maintenance. Pages
that read a stale claim are stale in turn; pages that only link to it for
navigation are untouched, and retained history keeps its text. Maintenance then
reconciles each stale page with the model: it rewrites a claim against current
evidence, marks it unsupported, removes it with `node.claimRemovals`, or retires
the whole page with `knowledge_retire`.

The canonical owners built on the deleted document survive it the same way.
Each loses only its pointer to the document, which can never be read again, and
is marked stale in its own store:

- A loop, and so a task in the owner's journal, keeps its state, title and
  schedule. A ledger entry names the deleted document; the loop's
  `last_update` does not move.
- An observation keeps its summary, claims and state; its citation of the
  document goes.
- A document or person annotation keeps its claim. The evidence atoms citing
  the document break, a surviving atom is promoted into the mirror, and the
  annotation turns `unverified`, including one left with no live evidence or
  whose subject was the deleted document. Nothing is invalidated.
- A temporal annotation keeps its sentence, interval and link to the document;
  its atoms citing the document break. It is reviewed through the loops it is
  linked to; one linked to no loop stays, ungrounded, until a deliberate update
  or delete.

Each surviving loop, observation and annotation, and each loop a temporal
annotation is linked to, is queued as a `review` owner change. The queue is
durable: it waits however long the Brain is off. Owner sync then projects the
owner without the deleted source (an owner whose every source is gone becomes
unsupported text), marks its node stale and queues it for maintenance like a
stale page. A later update to the owner never downgrades the pending review.
Only a reviewed decision may then change or remove the artifact: a canonical
update, `open_loop_delete`, `observation_withdraw`, an annotation revise,
supersede or retract, or a `temporal_annotation_update` or delete. An
annotation turned `unverified` is also re-judged by the re-verification sweep.
A revise whose check gets no answer leaves an unchanged claim's verdict and
timestamp alone; only a reworded claim becomes `unverified`. Background revises
yield to other verifier callers and may wait five minutes for a slot, with the
45-second limit starting only when the call does. Queueing a row stamps
`last_recheck_queued_at`, which sends it behind every other due row, so rows
that stay due cannot crowd out the rest of the backlog.
An annotation whose evidence document is gone is never served as a prior, but
`annotation_search` lists it marked `underReview` (for a person, apart from the
readable profile), even when its subject document was deleted, so the review
can revise or retract it.

`knowledge_retire` is the Brain's only way to take a wiki page out of service,
and it is a deliberate, reviewed act: it requires this run's
`knowledge_fetch({id, editing:true})` read at `expectedRevision` and a specific
reason, and is granted exactly where `knowledge_save` is. The page is withdrawn,
not deleted: the reason is stored on the retired revision, the whole history is
kept, the page leaves search, the page directory and maintenance, it can no
longer be cited or edited, and every page that read it is invalidated for
review. The root is never retired. Each retirement logs one content-free line,
`Wiki retired via knowledge_retire on <id>: rN→rM`.

Only the deletion of a canonical owner record (a loop, observation or
annotation) erases a knowledge node: that owner's own node, its history and
the owner records attached to it, such as the observations of a deleted loop.
That deletion is always the owner's own reviewed decision or the user's, never
a consequence of a source deletion. Its dependents, including wiki pages, are
invalidated, never deleted.

Maintenance assignments distinguish affected-claim repair from whole-page
curation (`review=true`), root orientation and evidence organization. Wiki curation carries an explicit
`wiki_curation` frontier goal and a node-specific editorial task, including when
review is adopted by an organization batch. Read the whole page for context;
a compact frontier still bounds which claims may be settled. A page
review considers useful subject context and consequential later developments;
root work selects relevant context and navigation from the current library.
These are model goals, not additional completion guarantees. A run may note an
observation for the morning brief when it finds something the owner would act
on; noting one follows the maintenance assignment and never replaces it.
A wiki may synthesize grounded context from canonical owners and evidence;
it does not become another operational owner of their state.

The `decision` role scores urgency, discovery relevance, dependency impact and
proactive review. Its ordered-level answers are normalized to 0–1. Missing or
invalid judgements take the conservative path; they do not establish that
content is irrelevant or verified. Without an urgency verdict, the change waits
in the routine tier behind immediate and soon work. An explicit input limit
keeps that schedule without retrying the same oversized urgency request.
Other work without an urgency verdict is marked
`awaiting_urgency` (shown as "Awaiting urgency verdict" in pending maintenance)
and judged again while it waits once the decision model answers; after a
failed retry the planner waits `soonDelay` before asking again. If no verdict
arrives, it runs when its routine delay ends. Maintenance tiers are configurable under
`brain.knowledge`:

| Setting                | Default | Purpose                                        |
| ---------------------- | ------- | ---------------------------------------------- |
| `immediateThreshold`   | 0.8     | Immediate repair threshold                     |
| `soonThreshold`        | 0.4     | Hourly repair threshold                        |
| `soonDelay`            | `1h`    | Delay for soon work                            |
| `routineDelay`         | `6h`    | Delay for routine work                         |
| `rootMaxChars`         | 8000    | Hard limit for the root wiki                   |
| `maxSeeds`             | 64      | Seeds per batch, packed routine sources too    |
| `maxFrontierNodes`     | 32      | Maximum offered frontier size                  |
| `maxFrontierChars`     | 65536   | Maximum JSON characters per frontier response  |
| `maxVisitedPerSeed`    | 256     | Bounded affected-region traversal              |
| `retryBackoff`         | `1h`    | First delay after a failed batch attempt       |
| `retryBackoffCap`      | `1d`    | Longest delay between those retries            |
| `maxFailedAttempts`    | 5       | Failed attempts before work is parked          |
| `contextHandoffRatio`  | 0.65    | Share of a reported context window a run fills |
| `contextHandoffTokens` | 120000  | Handoff input size when no window is reported  |
| `maxStalledHandoffs`   | 2       | Context handoffs in a row without progress     |

Evidence changes whose potentially affected regions overlap share a batch;
disjoint regions can remain separate. The root is a separately coordinated
aggregate so a shared overview does not join every project into one batch. A run that discovers an
existing canonical target reserves its affected region before verification or mutation.
If another run owns that region, it releases its own reservations and returns current
inputs to the planner, which can coalesce the newly discovered overlap. That handoff
ends the current model turn; it does not repeatedly retry an already contested write.
Routing hints carry source revisions and do not become factual support links.

Unrelated routine source changes are packed: once due, groups made only of
fresh source work (no charged failure) at the routine tier, ready and outside
every region an active batch holds, share one batch, up to `maxSeeds` sources
and `maxVisitedPerSeed` region nodes, so one run's fixed prompt covers several
sources instead of one each. Immediate and soon work, node work, retries and
work not yet due keep batches of their own. A pack is an ordinary batch: its
frontier offers sources in bounded chunks, a context handoff continues it, and
it completes only when every source in it settles. A failed pack charges only
the sources its run was offered, and each is then retried alone.

An import can leave many routine batches ahead of a newly due change.
When planning a routine batch the Brain checks the creation and edit dates
of its readable source revisions. Either date in the past seven days
qualifies, subject to a shorter `recentWindowDays` if configured. A change
must have reached its own deadline and have no charged failure. This also
works without a decision model. The planner records one qualifying work key,
without copying dates or content. Already planned batches keep their order.

For the first 24 hours after planning, that batch can move ahead of ordinary
work while the selected change and its frontier entry remain open. This
preference can apply at most once in four synthesis admissions, after the
joint review and proof repair preferences and the immediate and soon tiers.
The admission history survives a restart. Other batches continue in due order
and a paid continuation loses the preference. The rule changes neither
historical consent nor the budget, retry delays, or checks on evidence.

Debug → Brain → Maintenance labels a routine batch **Recent change** when
its current run carries the planning marker. Open it to see the latest
recorded start and the cutoff calculated from batch creation. A retry can
replace the start time. The cutoff is an upper bound. The label alone cannot
tell whether this batch actually moved ahead. A continuation or a pruned
run has no such label. The new timing fields include neither the work key
behind this label nor the source dates.

The preflight checks whether work needs an agent. It can prepare an offer
without including it in a tool response. For a row in the `offered` state,
zero attempts means no fitted response included that exact input yet. The
first response containing it records one attempt, even across a retry or
repeated reads. A retry prefers those unseen inputs at the current depth.
A terminal failure before any packet can impose a cooldown without spending
an individual record's failure allowance. While that delay holds, another
record sharing a subject cannot pull it into a new batch or adopt it
into ongoing work. A changed page revision gets a fresh chance even
when it was carried over from a different seed. The writer checks
ownership, the offer fingerprint, the Tasks setting and the erasure
generation before it records the selection. A later change of fingerprint
starts with its own count. Older outstanding offers keep their existing
counts. This records selection for the response. It conveys no evidence
receipt and cannot confirm transport or model comprehension.

When a worker publishes a new wiki page, the same transaction reserves it for
the publishing batch and queues a placement review. This prevents a planner
tick from assigning the page to another worker before the first worker
finishes connecting the sources. If the batch has no room for the review, it
waits for release. A competing reservation on another page can require a
handoff. The writer checks the source offer again before recording targets
and before abandoning a batch. A duplicate completion that arrives late
cannot cancel healthy work. A handoff ends the current model turn only
after the writer confirms that the work was returned to the queue.

The maintenance role receives the policy for reconciling an evidence
batch. It keeps the owner's instructions, language, privacy, time and
evidence rules. Directions for unrelated jobs such as producing scheduled
briefs stay out of this prompt.

A maintenance run on the Chat Completions backend starts with only
`knowledge_next_frontier` available. For a fresh batch the list grows as the
agent reads the offered work, including mixed batches of pages and sources.
Opening a wiki page reveals the edit and retirement tools. A root read can
reveal editing. Both operations still require a completed editing read
before a write. Joint completion appears with its organization offer.
A parallel batch containing only sources waits to show the full page save
until the library and candidate lists have been read, a page has been
proposed or fetched, or the work expands beyond sources. New page publication
still requires the inventory receipts. Existing owners get the general save
as soon as they appear on the frontier.

`knowledge_save` and `knowledge_edit` each describe their own revision and
evidence requirements, since a request can offer just one of them. The edit
list explains heading selection once for every operation. Each operation
keeps its own inline argument schema. The provider sees the same field
names the gateway validates, including `ref` for a batch of references.
Serialized definition size measures repeated input bytes. Token usage,
cache hits and the model's choice of tools need separate measurements.

The model puts page fields inside `node` and review fields beside it.
On maintenance runs only, if a save or edit has an ID but no `node`,
the tool groups the page fields defined for that operation. It can move
`expectedRevision` and `inputVersions` inside an existing `node` if each
appears in just one place. It never merges two maps or replaces explicit
versions with read receipts. Unknown fields and other mixed forms fail.
The same source, editing-read, version and evidence checks still apply.
Only pairs offered in that node’s `reconciliation` accept reasons. A refusal
points to the zero-based positions in the submitted `reconciliationReasons`
that were not offered, were repeated or still need original reads. Pair
membership is checked before any read receipts and again before saving.

When parallel maintenance requires reconciliation reads, the corresponding
write tools appear after their lookup. Fetching a loop exposes changes to
existing loops. Creating one requires a loop search. Observation, annotation
and time-index writes follow `observation_list`, `annotation_search` and
`temporal_query`, respectively. The server still verifies the exact subject,
scope and revision before writing. A tool offer applies to the whole response,
so a sibling call cannot use a tool unlocked by another call in that response.

Ordinary lookups and successful writes retain the current selection.
Missing prerequisites in the configured grants, resumed work, a conflict
or an unrecognized result restore the full authorized list for the rest of
the turn. Other backends keep their existing tools.

In Claude Code, the gateway holds each structured read until the CLI
returns the exact result for the same call and another model request
starts. A sibling call in the same response cannot use that read.
Truncation, interrupted delivery or a changed echo can require another read.

A synthesis run asks `knowledge_next_frontier` for work. The engine checks input
versions, runs relevance gates, and offers the next breadth-first frontier.
A complete source read still needs a review decision. When space remains
after the evidence and any source comparisons, the frontier names a
`nextAction` for the current work. The hint cannot settle a source or
change a permission. The agent handles the offers before asking again.
A revision conflict calls for a fresh offer. Only `done=true` signals completion.
The agent writes through validated tools. The engine records changed,
unchanged, skipped or deferred outcomes. Only material changes expand repair
into dependents. Concurrent edits invalidate an obsolete proposal rather than
letting it overwrite a newer revision. Interrupted work remains durable.
A backend that shortens tool replies records reads only for content that fits
in its final reply. Maintenance `knowledge_fetch` and frontier offers
carry the page body once in `markdown`. Ordinary reads show the text.
Editing reads and full offers keep the claim tags. For wiki and root editing
replies over 12,000 serialized characters, the gateway checks whether
every claim's text is exactly recoverable from its tag, including nested
claims. When this saves space, the reply omits the duplicate `text` fields
in `readOnly.claims`. Each claim keeps its ID, parent, references, verification,
witnesses and meaning revision. This changes only the reply. The cursor still
checks the full view. The run retains up to 16 original editing snapshots
within 2 MiB total. A snapshot larger than that cannot be retained even
when the reply fits. Reading a page never credits the underlying sources.
If necessary,
`knowledge_fetch` returns a sequence of `jsonPart` strings.
Repeat the same id and editing mode with `cursor` set to `nextCursor` until
it is null. The complete delivered view earns one read. Cursors live only
in the run, grant no read authority and restart on a changed view or privacy
scope. Codex can request a continuation after the app server echoes the exact
result, even if it reports usage for several parts together. Every part must
still pass the ordered delivery checks before a page counts as read. A missing
confirmation in the middle also withholds the editing snapshot. The writer
still checks the revision and references when committing.

If a maintenance run asks for the same paged editing read again, the gateway
can return `alreadyRead` with the revision and a few claim IDs to review.
This requires a confirmed complete read after a matching offer, the same
audience, and an unchanged snapshot including dependencies and verification.
A pending cursor, lost receipt or changed assignment requires a fresh read.
With `editing:true`, `focusClaimId` can show the exact enclosing top-level
claim and its `claimId`, including all descendants if the whole tree fits.
Use the returned ID for `replace_claim` on that tree. Use `replay:true`
to start over and read every part. A reminder or excerpt earns no new read
credit. For a changed claim tree, check all its evidence, including reused
references on parents and siblings. Use `knowledge_reference` for the
originals and finish any deferred reads before retrying the edit.

For a long original, `fetch_many` can cover it in parts at one revision.
A source excerpt can ground a brief item. It cannot settle whole-source
discovery, an unchanged reconciliation or a bootstrap skip. When the backend
confirms delivery on its next response, the run driver waits until the turn
ends to compare those confirmations with the requested records. Keeping the
full text in the transcript alone does not earn credit.

The first frontier is gated before starting the agent: a fully skipped batch
does not consume a synthesis turn. Discovery checks judge bounded source content once;
work with existing repair or discovery obligations bypasses this skip decision.
When the assigned decision model fails to answer that check before the agent
turn of a routine batch, the batch waits instead of failing open: its run is
deferred, without spending an attempt, and the model is asked again after
`soonDelay` (one question, not one per source). The wait lasts at most
`routineDelay` from the first failed judgement of the outage; after that, and
always for immediate and soon batches, for checks made during an agent turn,
and when no decision model is assigned, the gate fails open as before. The
outage is tracked in memory, so a restart asks again.
Sources too large to judge in full retain the interpretation path. An HTTP
413, a structured context limit on HTTP 400 or 422, or a local token count
that leaves no room for an answer affects only that request. The Brain
records a missing score, keeps the original evidence available and continues
checking other items. Such a refusal neither starts nor clears a model outage
or a model health warning. Skipped history remains eligible for bounded
reconsideration during organization.

A batch completes only when its whole frontier settles. When its run exhausts
its attempts first, or the batch is interrupted, the batch is abandoned but what
it finished stays finished. A work item whose own frontier settled, with no
frontier item of its own and no candidate decision still open, completes;
dependents its settlement expanded to, including pages a source selected as
discovery targets, become ordinary `change` work of their own. A selected page
keeps its exemption from the impact gate until it next changes. (Past 64 such dependents, every seed is retried
whole instead.) Everything else is queued again at its current input revision.

A run that dies on every attempt — the process ends mid-run each time, so no
attempt settles it — stays `pending` at the drainer's attempts cap, where it can
never be claimed again. Once its last claim is an hour old and it is not
executing in this process, the maintenance tick settles it as failed and
abandons its batch as for any failed run, so its region is free again.

Only a failed run charges a failure, and only to work it was offered or settled
without finishing; work the batch never reached is requeued as it was. Charged
work waits `retryBackoff`, doubling per further failure up to `retryBackoffCap`,
and is then planned in a batch of its own: it never joins or is adopted into
another batch, so an input one run cannot finish no longer holds its neighbours
open. While that retry is queued, or the work is parked, other batches do not
append the same page as a dependent. When a run retries a batch, inputs not yet
offered are offered before ones an earlier attempt was offered and left. At `maxFailedAttempts` the work is parked instead of requeued. Parked work
is not admitted again for the same obligation and input revision — not by the
planner, discovery intake, joint organization or review scheduling — until its
source document or page reaches a new revision, which is ordinary fresh work.
The root aggregate is never parked; it keeps retrying at the capped delay.
`GET /admin/brain/knowledge/status` reports parked work grouped by subject kind,
reason and tier; `GET /admin/brain/knowledge/pending-work?readiness=parked` with
that reason and tier lists it. Bootstrap admission and inventory coverage count
parked revisions separately.

The overview requests `GET /admin/brain/pulse?view=activity` for the live
queue, recent failures and run lists without recounting lifetime totals.
`GET /admin/brain/bootstrap?view=state` reads just the knowledge admission
state and reason. Discovery requests `view=summary` for controls and coverage
and `view=inventory` for the per-import breakdown. The monthly timeline and
inventory can finish independently. Omitting the view returns the full report.

The portal requests `GET /admin/brain/knowledge/status?view=maintenance` for
pending and batched work groups and the pending cascade count. Omit the view
to inspect all ledger totals. `GET /admin/brain/knowledge/batches/:id` includes
a `subjectRef` on frontier entries for the first fifty distinct inputs where
readable. Missing or unreadable references and those beyond the limit are null.

New evidence needs discovery even when no dependency points to it yet. The
agent searches established context, adds evidence to existing synthesis, or
proposes a scoped page candidate. A source does not require its own page.
Agent transcripts are excluded from automatic source discovery. When explicitly
cited as evidence, their edits and deletion invalidate existing dependents for
repair, like any other source.
Newly arriving historical evidence is considered without treating its events
as new commitments or allowing an old proposal to overwrite an accepted plan.

## Pages state a subject, not a log

A wiki page states the current understanding of one subject: what it is, how it
stands now, its recurring patterns and its material exceptions. Individual
events stay in their sources and the time index, and a page's earlier states
stay in its revisions, so a page is never a chronological log of either.

Automated status streams (build and deployment results, monitoring and uptime
alerts, shipping updates, account, billing and transaction alerts) record
events about a subject. Most of their notifications change nothing durable and
leave every page unchanged. One that does change the understanding of its
subject updates the page's current-state passage in place, with the change kept
as a dated sentence in the section about that aspect. The same holds for a
source discovery that names an existing page as its target and for a joint
organization pass, whose cohort is a window of evidence interpreted around the
same time, not a subject: no section is named for a date, a batch or a cohort.

### Finding connections across a batch

Both maintenance modes ask for an account of each durable subject, including
the quieter ones. Compare the earlier request, the response and any evidence of
execution separately. The frontier may suggest pairs of offered documents
sharing a distinctive reference or multiple uncommon words. In a small group,
a phrase in one title repeated in two independent bodies can also suggest a
comparison when the records share another clue. The agent checks for context
that would still matter after the associated actions are complete. The comparison
uses only visible excerpts and drops out when the frontier budget is full.
It cannot confer read authority, settle a claim or make the documents about
the same event.

A joint organization pass also works with Tasks disabled. Each source still
requires its own decision, followed by a versioned decision for the group.
The agent can finish a group with no page. A blocked first group no longer
holds back every later group. A subject tied to Tasks, including a retry,
is unavailable after opt-out. New groups can shrink to fit the work limits.
A retry preserves the original evidence set.

### How new evidence reaches an existing claim

A reply can settle an open question even if the page never cited the reply.
Before the discovery score can set a source aside, the engine looks for
relevant existing claims. It checks links such as replies and thread membership
and compares distinctive words and identifiers in the title and the first
4,096 characters of the source with the subjects of maintained records. It
favours questions, disputed or unsupported claims, and language indicating
a change of state. Identifiers, years and known time bounds help separate
similar subjects. Missing dates and similar names still leave ambiguity.

The lookup is local and bounded. A migration queues existing nodes except the
root and observations. Withdrawn nodes lose their entries as the queue drains.
A change in title, meaning or cited source version queues the node again.
Refreshing the same words against a newer original can make a reply relevant
while a discovery score is pending. A maintenance pass prepares
up to eight batches of 12 records, with up to 48 hashed terms per record, giving priority to the
title and unsettled claims. A queue ticket prevents an older computation from
replacing newer work. Common terms matching more than 32 nodes are skipped.
The index can lag and does not guarantee that every connection will be found.

Each term occupies 12 bytes before SQLite overhead. The inverted index stores
an integer key for its owner and keeps each full node identifier in one
mapping. Upgrades rebuild this derived index from the records. SQLite may
reuse the freed pages without shrinking the database file. The synthetic
comparison in `scripts/bench-knowledge-cues.mts` measures only index storage,
construction and lookup. It checks that both representations return the same
owners.

Before applying a low discovery score, the writer checks that the cue queue
was empty when matching began, is still empty and has issued no new ticket.
This catches even a page published in full while the score was being computed.
Discovery can publish one batch before matching, then match once more with
the same score if a concurrent edit made the first lookup unsafe. If the
index is still changing, the source goes to the agent. A similar check keeps
members of an organization group available when its lookup is incomplete.
The writer also compares the bounded reply links used during selection.
For a short reply under a matching message header, the writer checks
the source declaration, draft status and split status again, even if
the message had no parent. These can change while the document revision
stays the same. The writer reads only metadata for this check.

When a page or task changes between a match and the write, the writer
rolls back all the matches in that selection. Before presenting a source,
the engine can repeat the lookup once without repeating a model decision.
If the target keeps changing, other ready items can proceed and the source
waits for a later pass. A changed source or a run that no longer owns the
work still fails its own check.

The same checks protect a source the agent reviewed. A page can appear after
the first lookup or even while the agent is reading the reply. On delivery
the coordinator records any newly required claim reviews. It keeps the lookup
version for at most eight offers in memory. If the version changes or is
missing, it matches the source again before recording coverage. A concurrent
change during that final write gets one local retry with the same decision.
Repeated changes leave the source open for a fresh read. Weak suggestions
alone still cannot trigger a mandatory review.

A new link can resolve after a score has already settled. When that link
connects the gated reply to a supporting original or a current question,
the gateway moves its next review forward. An ordinary organization pass
still checks eligibility, exclusions and the current revision.

A reply can also arrive before its page. On a current wiki publication the
reader selects up to 12 of the first 48 priority claims, taking unsupported
questions first. It checks up to six references per claim and 12 distinct
originals, following at most 12 reply links per original in reverse insertion
order. Where a source describes exact message identifiers
it can also check threads with up to eight entries, including ineligible
ones. A match needs the same account and stream. Ordinary navigation keeps
its larger limit.

When neither link nor thread identifies a screened reply, the reader can
reconsider one short record from another channel. There are at most two
lookups per page. Open questions with a single original as context come
first. They can match a one-word outcome such as “Agreed.” Any remaining
lookup can check an asserted, undated top-level observation of at most
768 bytes backed by one original. In that case the update must differ on
a comparable field such as a time, price or measurement. It uses the ordinary comparison
rules and skips quotations and multiline replies.

In both cases the claim and both titles must share a distinctive reference
and two subject words. Generic claims use neither lookup. The reader checks
the latest 32 screened organization decisions across all sources, once per
batch of cue updates. Exactly one matching candidate must postdate
the original. The reader considers complete records up to 2 KiB and uses
at most 128 bytes of reply text. Only for a declared message can the
reader set aside a matching title and labeled fields above a separator.
It skips drafts and split records. The writer rechecks that declaration
without reading the body. Competing candidates, an explicit parent (even
unresolved), a different code or uncertain timing keep the ordinary schedule
in place. The normal review still has to read the originals and decide
what, if anything, changed.

The first reading can prevent a stale publication. In a run already
reading original records, the first frontier with a distinctive title
reference and two subject words can request one comparison. The worker
checks up to two different subjects against the same 32 recent screening
decisions. A repeated reference among eligible titles is ambiguous.
A newer, standalone sentence with the same subject can appear as
`possibleUpdate` on the original. The hint fits in spare space and
contains just an instruction and two references for `knowledge_reference`.
A missing hint, a full response or a failed lookup leaves the scheduled
work intact. The hint records no read, changes no review deadline and
makes no claim about whether the statement still holds. The agent has
to read the originals and follow ordinary publication and evidence rules.
This opportunity requires a reading of the earlier original. It does
not scan the entire archive or guarantee that a later edit is found.

The reverse comparison can help when a new instruction names different
details without saying what it replaces. On the first eligible reading per
run, the same worker can check up to two complete, short originals against
earlier wiki statements. It follows direct replies and uses up to 24 terms
per original from the local question index, favouring distinctive references
and uncommon words. It checks at most four candidate pages per original and
the first 24 claims per page. A tie, conflicting reference, earlier matching
route or higher-priority `possibleUpdate` can leave the original alone.

A `compareEarlier` hint contains one whole statement, its topic and its
claim reference. It fits in at most 720 spare characters after the usual
reading instructions. The gateway rechecks the page revision, visibility and
support on delivery. The statement must have direct support from one to three
originals whose recorded creation and modification times precede the new
record. The editor must check scope and read the originals before relying
on the hint. It grants no read credit or permission to edit. It creates
no review, changes no worth decision and cannot on its own suppress or
replace a fact. The run's tool result shows exactly what was offered.

At most two previously gated replies per page can become due. The writer
rechecks the ticket, page revision, both originals, any link, prior review
and deadline. The only change is to the deadline. These limits mean older
and crowded conversations can still be missed.

A collector can declare how to identify replies after both messages have
already been indexed. A changed declaration leaves one checkpoint per
source type. The next organization passes consume at most one such
checkpoint per tick, within budget. Each looks at the latest 128 screened
records across sources as of the change, probes at most eight matching
threads, and can advance at most two reviews. The writer checks the
declaration, current source revisions and page claim again. Earlier records
outside that window keep their usual review dates. Unchanged declarations
on reconnect do not repeat the check. If a matching claim still links to
the same parent but the page revision changed during selection, the
writer requests one new read at the same cutoff. Further page changes
do not block later checkpoints.

An open question with a reference code can also match a code-free reply
by its subject and language suggesting a response. In that case the model can
see a `possibleReplies` hint on an admitted source. This weaker match does
not bypass the discovery score or reserve page work. A competing code prevents
this fallback. A unique code in a terse subject can surface a question even
without a second shared word. The index normalizes common ticket separators,
preserving leading zeros and qualifiers. A weak match needs an unambiguous
winner. A possible reversal or out-of-period lead can still be worth showing
to a reader without causing a mandatory review.

When two to four possible replies tie, the router can use the direction of
resolved one-to-one correspondence to distinguish them. This requires
distinct people and current originals. Group messages and ambiguous
identities give no tie-break. The match remains advisory and the router
does not save another copy of the contact information. For a direct reply
or an exact reference, the router also compares short, explicit replacement
values such as a weekday, time or price in the same currency. It performs no
time-zone, currency or unit conversion. Keep signs on amounts. A range is
not a single replacement price. Qualifiers such as a pricing unit can
prevent a comparison. Short measurements can match the same case-sensitive
symbol or, for common units, a localized name. A decimal comma and point
are equivalent for one or two decimal places. A written ratio needs the same
denominator. A total cannot stand in for it. In ordinary prose a phrase like
“per shift” can be ambiguous. Check the original wording at review.
A reply can change a value to one
already quoted by an independent record. If it changes just one field on
the addressed original, that field can still receive a review. An echo
of another field on the same original or an ambiguous bare ticket does
not select a correction by itself.

Up to four owners per source can become durable discovery targets. Each
can bring up to four claims at its strongest match level into one review.
If two claims on the same page rely on the same request, an incoming
reply can affect both. A link to an original takes priority over unrelated
questions even on a long page. A frontier
can show the source and claim IDs with `linked_evidence`, `open_question` or
`subject_update` under `reconciliation`. The hint is tied to both revisions.
The agent must still read the evidence, check the person, period and decision,
and establish any dependency through a normal save. A match alone never
answers a question or completes a task. Use `modality: "question"` and
`epistemicStatus: "unsupported"` for an unresolved point, with references that
only frame the question marked `context`. A direct reply to the current
revision of that original can also reopen the question. Sharing a thread or
carrying incidental context alone cannot trigger that rule.

A brief answer can arrive one message later. For example, a reviewer might
leave a permit question open after reading “I'll check” and later see
“Approved” in reply to that message. When ordinary matching requires no
review, the router can reuse the earlier `insufficient_evidence` decision.
A weak subject match alone cannot displace this fallback. The router needs
a single current wiki question with just the opening message as context,
the same page revision the reviewer saved and the same original versions.
The source must identify both replies unambiguously in a three-message
thread with one subject and strictly ordered dates. Competing uses of the
replies, a second question, a branch or a conflicting link prevent this
fallback. It checks only complete messages up to 2 KiB each. The last
body must consist of a short decision with no other text.

The writer checks the identifiers and earlier decision again before
scheduling an `open_question` review. When space permits,
`knowledge_next_frontier` can include a `replyCheck` with three references
and a request to read them in order. It checks at most one thread per
delivery. These pointers give no credit for reading, add no dependencies
and leave the question open until the agent reviews the evidence.

Maintenance can discard a pending hint for an older generation of an original
only after confirming the newer generation is readable. A content change
alone cannot prove that a hint is obsolete. A reader examines up to 128 keys
at a time. The writer rechecks up to 16 proposals and removes a discovery
target only when its last hint goes away. This leaves reviewed decisions,
coverage and outstanding reviews intact. The scan starts at startup and
focuses on subsequent source edits as it catches up. It keeps the edited
IDs through all batches of one pass. Edits arriving during that pass get
the next one, even behind the cursor. A change in excluded sources or
more than 128 distinct queued IDs requests a full pass.

Saving a possible match checks the original's exact generation and the
target's identity, revision, visibility and withdrawal. It does not load
the target's Markdown or recheck every source the page cites. A stale page
can need a repair. A candidate grants no evidence authority. Reviews and
actual reads still check the underlying support.

For each of the reply, containment and thread links, the router inspects
up to 12 recent links per direction before checking the other document.
It selects up to 12 distinct neighbors plus a direct parent identified by
message headers. Each neighbor has a separate lookup for up to 24 supporting
claims. For a direct reply, the extra question lookup inspects up to 24
context links per parent. Ordinary citations cannot spend that allowance.
The router keeps up to 16 linked records and 16 title or text matches.
If those lists leave room, it can check up to four more records with
questions about a direct parent, still within 32 records altogether.
At equal relevance a question about the parent wins a tie with an incidental
thread match. Other context links can still fill the question window,
and a stronger match can take priority.

A current page can start a smaller review when every incoming selection points
to specific open questions or linked evidence. The initial list also includes
stale claims and changed dependency versions. Nested conditions, a full list of
four matches for one source, more than 16 arrivals, an explicit request to
review the page or unfinished work on the same frontier keep the wider review.
The source can still affect other claims through an edit. Each reference gets
one version lookup per snapshot even if many passages share it. On an unchanged,
previously verified passage supported entirely by ordinary originals, the
writer can check the versions and visibility without loading the original
bodies again. A change of support or context requires fresh checks.

A new source can require an initial decision even when the engine did not
schedule a recheck. The agent sees an explicit review flag on a source only
for a recheck. After reading a group of originals, it considers what to
retain across the group and whether any commitment still requires action.
An empty lookup alone does not establish duplication. When space permits,
the frontier names relevant writing tools before giving completion guidance.
Joint organization work and a Brain without Tasks omit the loop suggestion.

The optional `review` field on `knowledge_discovery_complete` records the
agent's intent for the admitted source. It can use the new information,
recognize a duplicate, wait for context or mark the item unrelated. The
adoption log includes only the choice and target count. A report of `use`
must name a record needing review in `targets` or follow a successful action
that cites the read version in this run, such as a task, a fact, a page
proposal or a saved claim. For a proposed or applied task change, only new
document links and quoted evidence count toward maintenance reviews. Other
records in the batch remain leads for finding related tasks. A proposal counts
when it creates a candidate. Saving or editing a page counts sources cited by
new or changed claims, including repairs to an evidence version. Looking up
an existing candidate or carrying forward an unchanged claim gives no credit.
An edit to a dated entry counts added links and evidence checked on that call.
A source assigned to an outstanding joint
organization decision can settle before the joint action. In other cases
the worker asks the agent to act on the source or reconsider the label
before settlement. A matching action
only checks that the agent acted. The separate support and relevance
checks still apply. Other choices and older clients omitting the field
keep their usual behavior. No label grants write authority, removes an
existing target or creates a future reminder.

A successful write may include `pendingDiscovery`, a short list of source
reviews that still need a decision. The gateway checks up to six originals
from the accepted action against their read versions, delivered offers and
current access. Replaced offers and settled sources drop out of this list.
The agent still needs to finish any other work on each source and settle it
explicitly. A proposal can trigger this reminder before a page exists.
A joint organization decision stays separate. The next frontier remains
the authority on outstanding work.

A page can change between selecting an earlier reply for review and
publishing that selection. Even saving identical wording advances the page
revision. The writer leaves a stale selection pending so the next reader
can check the reply against the current revision.

The writer records the outcome of each routed source and claim separately.
A new dependency, dispute or removal is visible from the committed change.
For an unchanged claim the agent can supply `reconciliationReasons` with a
source ID, claim ID and reason after reading the offered version in the
same run. Only pairs from that node's current `reconciliation` list qualify.
A version in `inputVersions` is insufficient. The agent receives separate
instructions for an absent pair, a missing read and an expired offer.
Task matching follows the current evidence revision, including a change
to the title or date even when the body stayed the same.
Earlier events, different scopes and information already on the
page are distinct reasons to preserve a claim. Insufficient support leaves
a deferred decision. A change without attribution to this source does not
establish that the source resolved anything. A partial save carries pending
pairs to the new revision. A separate edit to a sibling can also advance
the page while a claim is pending. The engine compares the claim revision,
so the next review can still consider its original lead. These notes remain
separate from factual evidence.

Each writer transaction projects up to 32 routing decisions. An explicit
explanation is part of the edit itself. For a large batch the gateway keeps
its position in the original offer and resumes the rest on a reader and
the background writer. New edits to that page wait for the final group.
The gateway rechecks the source versions and exclusions on each group. A
changed or inaccessible source cannot newly settle a claim. An interrupted
save can finish on a later scheduler tick. A purge removes the position.
A restore projects the outstanding changes before discarding the work queue.
The initial save still checks all offered sources for changes in one
transaction. If at most 32 discovery targets point to the page, only those
targets can have routing decisions. An index lookup skips ordinary references
without scheduling continuation work for each group of 32. A reader may
reuse the ordered list for the same immutable batch, page and fingerprint
while the offer still exists.

A live, unresolved challenge to a claim can block the agent from using it
directly as verified support, including through another claim. Deferring
keeps the challenge open without scheduling a retry. A later page review can
offer the same pair again if its source version is still current and readable.
The agent needs a fresh read in that run to explain a decision to keep the
claim. A partial edit or a review that skips the pair leaves it deferred.
Replacing a citation can change the claim revision without changing the
statement. Changing whitespace or a single closing period or exclamation
mark cannot clear a challenge by itself. Word boundaries, internal punctuation,
case and signs still matter. Restoring the challenged statement also brings
back its check. A later explicit review can still consider the challenge when
the original witness is gone. The agent checks the source again before
explaining why the statement stands.

The gateway checks the source generation, visibility and whether a later edit
changed the statement. The lookup seeks directly to each source's current
version. Older versions of that source cost no extra slots, and restoring a
challenged version restores its check. The answer check examines up to 64
distinct source IDs and 16 current matches for one claim, with 128 source
lookups across the proof. On overflow the agent needs to read the sources.
An unrelated sibling can still qualify.

### Screening routine updates

Most routine notifications never reach a page. The discovery worth gate (the
`decision` role's `discovery` question) scores a machine-generated status
notification that only reports another routine outcome of its kind (another
failed or passing run, another delivery scan, another ordinary charge) at its
lowest level, even when it names the owner's project, account, order or card.
Without a matching claim, a low score can settle the source as `gated`
without a model turn or page review. The decision ledger records the score.
An existing discovery target survives a low score on the source. A notification that changes
the state of something the owner tracks or depends on (a first or new kind of
failure, a changed cause, a recovery after a sustained problem, a lost or held
parcel, an unusual or disputed transaction, an access or security change) is
interpreted as before. A run that does interpret a source names an existing
page as a discovery target only when the source changes what the page should
state, because a target makes the whole page due for maintenance.

Organization cohorts regroup evidence that was interpreted earlier, often
under an older version of that rubric. Before a chronological or subject cohort
starts, each member without a `discovery` verdict under the current rubric (for
its current content) is judged once through the same gate, and the verdict is
recorded in the decision ledger like any other; a recorded current verdict is
reused. A low-scoring member without a matching claim is withdrawn from organization. Its organization
coverage turns `gated`, so no cohort selects it again at that revision, while
its interpretation and anything built on it stay as they are. The pass logs one
content-free line, `Organization cohort screened: <kind>, N of M source(s)
withdrawn as low worth`, and starts the cohort with the remaining members, or
none when fewer than two remain. Without a decision model, or once the budget is
spent, members are kept. A publication retry is not screened. The organization
guidance settles members that only repeat what a page already records without
naming that page as a target, since saving it unchanged still spends a revision.

Two save-time checks hold this deterministically, before any paid check, on
both `knowledge_save` and `knowledge_edit`:

- A save that adds a date-named section to an existing page is refused when the
  page would then have at least four date-named sections making up most of its
  sections. A save that keeps or lowers that number (an in-place update, a
  consolidation) always passes, as does a new page.
- A new or changed title of four or more words that repeats the title of a
  document the page cites (by word-set similarity of at least 0.8) is refused.
  A page is named for its subject (a person, place, organization, system,
  account, project, arrangement or event), not for a message's subject line, an
  issue or ticket title or a notification headline. Shorter titles are names in
  their own right and are never compared, and an unchanged title is never
  re-checked.

No existing page is rewritten or retired from code. A page that already reads
as a log (at least four date-named sections, most of its sections), or that a
refused save would have turned into one, gets one immediate whole-page review,
the first time a maintenance pass or a save touches it. The request is recorded
on the page (`metadata.reviewRequests.log_curation`), so no later pass
queues it again, and logs one content-free line, `Wiki <id> queued for review:
…`. That review can consolidate the dated sections into the subject's current
state, or retire the page with `knowledge_retire`. Its curation task for such a
page steers a record of routine notifications with no durable state beyond them
to retirement with a reason. Otherwise it asks for a short account of the
subject's current state built over several saves, since one save may remove at
most half of a page's claims: a review save that leaves the page a log with
fewer date-named sections queues the next review, so consolidation continues
until the page no longer reads as a log, and ends because that number falls
each time.

## Excluded sources

Background candidate lists, proposal matches, decisions and publication omit
a candidate if any of its evidence comes from an excluded source. The same
filter applies when a run reads related candidates on the frontier. A later
settings change can hide an in-flight result even when its write has already
committed. Existing published pages remain visible under the normal read policy.

`brain.excludedSources` names sources the Brain never processes. An entry is a
bare source type (`codex`), covering every source of that type, or an exact
source id (`github:someone`), covering one source; matching follows
`sourceIdAddresses`, so a type never matches another type that merely shares its
prefix. Entries are validated for syntax only, so a type can be excluded before
any source of it is installed. Every consumer reads the list live
(`brain/source-exclusion.ts`), so a change applies on the next tick or tool call.

- **Admission.** The engine reads an excluded document as absent: intake
  acknowledges its journal entries without enqueuing work, recent-inventory and
  historical admission skip its source, organization cohorts never select it,
  the daily batch enqueuer skips it, and any fallback waker ignores it. Each maintenance
  tick withdraws pending source work for excluded documents, whatever admitted
  it, after every admission step and before planning, without settling
  coverage, so historical review can admit them once the exclusion is removed.
  Organization revisits skip evidence from excluded sources, and the planner's
  urgency judgement never reads one. A frontier item already batched settles as unchanged without a model
  turn. A queued datum, bootstrap or daily run for an excluded subject completes
  in preflight without a model call.
- **Reading.** A background run's read ports are wrapped
  (`brain/runtime/source-fence.ts`). Search drops excluded hits, their
  breadcrumbs and any graph context that touches one. It also filters
  source dates even on an empty result, omits unfiltered candidate counts
  and rebuilds picture origins from visible hits. Both the initial and
  final source exclusions apply during search. A fetch or URL lookup of an
  excluded document reads as missing. Connection traces, time-index results and entity context omit
  excluded documents and sources, and `run_sql` is scoped to the tables of the
  remaining sources, as for a source-restricted grant. The temporal reads that
  build run prompts (datum projections, nearby timeline, digest horizon) are
  fenced the same way; the datum neighbourhood, the morning brief's citations and
  maintenance seeds exclude them. When a temporal annotation combines
  permitted and excluded evidence, its whole entry is withheld, including
  its sentence and dates, inline hints, and prompts to refile it. Filtering
  precedes pagination. Hidden items use none of the morning brief's calendar
  allowance. Window totals count visible entries across pages. Changing source
  exclusions requires the background reader to start over with a fresh query.
  The morning and nearby timeline prompts distinguish a completed read's
  start from a date through which the source guarantees coverage. The
  timeline's list of delays is partial. Neither prompt includes the names
  of missing folders or channels in its freshness summary.
- **Citation.** Every tool call of a background run is refused with
  `excluded_source` when its arguments name an excluded document, as an id, a
  list entry, an object key or a `source:<id>` reference in text; arguments too
  large or deep to check are refused too. No new loop, annotation, temporal
  annotation or page claim can rest on one. A `knowledge_save` or
  `knowledge_edit` may carry a claim that already cites an excluded document
  through unchanged — the same text, references and claim state as the
  revision it names; the resulting page is compared claim by claim, so a new or
  changed claim citing one is refused even when the call never names the
  document, before the verifier could read it. The save never shows the
  verifier a claim whose supporting references include an excluded document:
  it keeps its verification only while its stored one still holds, and is
  otherwise saved unverified, unexamined (`knowledge/service.ts`).
- **Maintenance.** A run cannot re-check a claim that cites an excluded
  document, and that is not evidence against the claim. While none of the
  claim's own references changed, maintenance does not offer it for review: the
  engine settles its outcome as `skipped` (not examined, never verified) before
  offering the page (`knowledge/unreadable-support.ts`), and the run keeps it
  unchanged when it saves the page. A claim whose own reference changed or was
  deleted is still offered, because a real change is the Brain's to judge.
  The wiki value and factual-repair judgement a page save asks for is not shown
  an excluded reference's text, only counted among omitted references. An
  outcome judgement (a loop's creation, update or synthesis save) is judged on
  its readable linked documents only; with none left it has no source context
  and is recorded unavailable without a model call, as for missing evidence. The
  morning recheck does not show the salience gate an excluded citation, and an
  observation citing one ships with its claims unchecked rather than going to
  the verifier.

The owner's deliberate searches and memory tools can still read these
sources. Automatic orientation skips original proof reads from an excluded
account, including when the life overview depends on that original through
a wiki page. This applies to the shorter lists and the retained overview
between turns. The exclusion does not erase saved page text, unchecked
legacy overviews, page titles or earlier conversation history. Existing
knowledge derived from an excluded source is kept and stays visible to Brain
runs as knowledge (annotation evidence quotes, loop document ids, page claims);
the re-verification sweep skips affected document and person annotations.
The check includes the primary citation, any live additional citations and
the subject document. A comparison of contradictory facts waits while its
group depends on an excluded source. A change of scope cannot count as
a completed comparison. Retracting or replacing an annotation in a
background run checks the records on both sides. A profile withdrawal
also checks every original needed to assess what would remain. If any
are excluded, the assessment cannot remove the fact.

A request already sent cannot be recalled. Wiki, observation and annotation
verification check scope before each submission, including a retry after
a malformed reply. The annotation routes mark affected records
`notRechecked: "source_excluded"` by the sweep's own rule, read from the live list,
and the portal shows that label instead of the stored state. Source edits and deletions still invalidate
dependent knowledge as usual. Journal entries acknowledged while a source was
excluded are not replayed; historical review within `brain.bootstrap.horizon`
admits those documents once the exclusion is removed. Bootstrap status reports
the active list as `excludedSources`, the discovery timeline counts unreviewed
excluded documents as `excluded`, and inventory status reports an `excluded`
window, none of which reads as pending.

## Claims and context

Wikis, root text, loop descriptions and annotations use Markdown with
addressable claim spans:

```html
<claim id="setup" refs="source:document-id#evidence:passage-id">Setup is at 08:00.</claim>
```

Wiki/root writes refuse malformed heading starts such as `<## Heading` with
actionable feedback before paid verification. Use ordinary `## Heading` inside
claim tags; literal examples remain valid in code, block quotes, or escaped text.
Existing stored text is not silently rewritten.

Tags can nest. Each claim has its own ID; references can name multiple source
passages, other claims, or canonical loop fields. Support, contradiction,
context, applicability and verification state live in structured storage.
Nesting alone does not supply evidence for the enclosing assertion. Structured
claim state also records attribution, modality (observation, reported statement,
proposal, commitment, inference, recommendation or question), and epistemic
status (asserted, disputed or unsupported). These are distinct from verifier
results: an agent cannot declare its own claim verified, and disputed or
unsupported claims cannot serve as verified support. An explicitly unsupported
question or context span may use `refs=""`; the attribute remains required,
and a claim without supporting references cannot be verified.

Normal reads and search omit tags. Editing reads retain them, while provenance
and revision history remain inspectable. Full wiki and loop reads include bounded
claim-to-reference groups when a readable current projection exists, with source
titles, source dates, observed dependency versions and current versions. Claim
state includes modality, attribution, epistemic status, validity dates and support
logic. Verification distinguishes literal claim support from page-context support;
a stale page conservatively marks its claim support stale. References in one
group follow its all/any support logic; they do not assign individual phrases to
individual sources. This context helps select evidence without reconstructing an
entire page, and does not independently verify its claims. Exact-ID loop reads
retain done/dismissed status and history while list/search return active loops;
erased or physically deleted owners remain unavailable. The mutation boundary parses markup,
checks references and versions, and invokes the entailment verifier on changed
claims. For wiki and root claims, verification also checks attribution implied by
page title, section headings and enclosing claims. Moving unchanged words to a
different scope requires fresh verification and changes the claim's meaning
version; old literal-only proofs do not verify this placement. Exact-claim
references preserve that scope when used as support; a nested claim cannot supply
verified downstream evidence while an enclosing claim lacks current contextual
proof. Enclosing support and semantic state are dependencies too: changes to an
ancestor's evidence, attribution or modality invalidate affected descendants and
their consumers. Independent assertions should be sibling claims when neither
supplies the other's context. Context is not an independent source of additional facts. Generic organizational
headings do not make explicitly historical statements current. Oversized placement
context is refused rather than silently truncated. An unavailable verifier leaves a claim unverified.
Contextual judge calls require separate content-in-context and placement assessments.
For a claim requiring multiple premises (`all`), the content assessment must
use an authorized passage from each supporting reference. A reference
used only to place the claim under a heading cannot establish an outcome.
For wiki and loop claims the gateway checks the segment IDs against their
respective originals. For an annotation it needs a distinguishing quotation
from each premise across the checked assertions. A quotation found in more
than one premise cannot establish which one the verifier used.
A model can still misinterpret a passage it did cite.

Use `any` for independent alternatives and mark background as `context`.
The gateway still checks one chosen alternative on its own. Earlier joint
verdicts cannot demonstrate which parts contributed. They await a fresh check
under the normal review schedule. An incomplete positive response can get
one protocol repair. If the check is still incomplete, the claim cannot
supply verified support.
Positive proof requires source-exact witnesses; a valid unsupported assessment refuses
support without requiring a quote proving absence. Missing or malformed assessments
cannot establish verified support. MiniCheck cannot check this contextual protocol
and reports unavailable before inference; ordinary literal MiniCheck checks are unchanged.
Contextual calls request up to 2048 output tokens and record usage even for invalid replies.
The verifier only asks whether a claim's own citations entail it, so a page can
repeat a figure its source got wrong even when an annotation on another document
records the correction. Before a wiki's changed or reviewed claims are saved, each
claim is searched against the knowledge mirrors; current annotations and pages that
share at least three distinctive terms with it, rest on a document the draft does
not cite, and that the run has neither read nor written are returned in a one-time
refusal per page per run, so the run states the corrected fact or keeps a claim
nothing bears on. The check is advisory and saves without it when search fails;
it sees a record once the record's mirror has been indexed.
The library read is paged, so a run can miss the current page that already
covers a new page's subject. Before a new wiki is published, its title, scope and
leading claims are searched the same way; any of the three closest current pages
that `creationAssessment.relatedPageIds` does not name is returned in a refusal.
The run reads them and either enriches one and settles the candidate as `merged`,
or names them with a reason the new scope is distinct and saves again. Naming a
page still requires reading it, and the check is skipped when search fails.
After an annotation is created or revised, current pages that share its matter and
do not cite it have their next review brought forward through the ordinary review
gate, and the write's result names them; in a source discovery the run can target
a page the annotation corrects for repair in the same batch.
Knowledge source revisions cover body changes and source title/date changes, including
changes that later return to an earlier value. Body content hashes still identify exact
quotes and deduplicated content; they are separate from dependency revisions. Source
references expose both values. Existing tracked sources receive one invalidation when
upgrading from body-only revisions; normal maintenance repairs their dependent claims.
Verification records a model judgment, not a guarantee of factual correctness.
Document and person annotation hints include the owner's recorded verification
state; a missing recorded state is exposed conservatively as unverified.
Well-formed markup
is not proof of factual completeness; untagged prose does not inherit verified
status from neighboring claims. Synthesis mutation tools require every nonblank
text span, including headings, to be inside a claim tag. This structural
coverage check is separate from entailment; migrated legacy owner text remains
explicitly unverified until repaired.

A wiki supplies context; a loop tracks an outcome. Organizational links can
express project membership, page hierarchy and separately trackable subloops.
They do not imply evidential support. Operational blocking and completion stay
in the loop's canonical fields. Closing or retiring a loop preserves its useful
history; deleting its evidence invalidates it for review like any other change.

A loop keeps the same completion criterion as its evidence develops. Titles and
descriptions may clarify that outcome; a shared person, topic or project does
not make a different action the same outcome. Correct unsupported or
misunderstood framing transparently in the ledger, or dismiss/remove the loop
under the retirement rules with an explicit reason; never substitute another
task's completion for fulfilment of the original outcome.
Track a distinct supported action separately and preserve relevant context links.

Wikis are navigable reference pages: a descriptive title, a concise introduction,
and sections for distinct supported topics. Their structure grows with the
evidence; there is no page or section quota. Markdown links to existing wikis
(`wiki:<id>`) and tracked outcomes (`loop:<id>`) provide navigation. These links
do not establish evidential support. Keep a section heading inside the first
relevant claim block, with newlines around its Markdown content, and retain
separate claim spans for subsequent assertions.
A scheduled wiki review considers the page's scope, related outcomes and a
bounded selection of current evidence beyond its existing citations. Ordinary
change propagation can remain focused on affected claims. Numeric review signals compare the current wiki with its last persisted whole-review snapshot. Doubling its claim count or plain-text length makes it eligible for a review-timing judgment after the existing `routineDelay`, even if individual claim verification is recent. The gate can still defer or leave it dormant up to the existing maximum-interval backstop; its recorded decision suppresses repeated unchanged-growth judgments on subsequent ticks. This signal nominates consolidation, not a guarantee that a rewrite is needed. A review that completes with a claim still unverified leaves the node due, but each further such review since its last fully verified review doubles the wait before the next one, from `soonDelay` up to `maxReviewInterval`, so a claim the verifier cannot confirm does not buy a model turn every hour. Accurate older text
does not by itself establish that a page includes the relevant developments.
Reviews reconcile earlier requests with available later replies and both open
and completed outcomes. Durable decisions retain their attribution and material
qualifications; several messages about one matter need not become separate
sections. Time-sensitive passages identify the event and date anchoring a
relative window, or explicitly retain an unknown anchor. The date on a document
does not establish the date of an event it discusses.
Routine notifications remain available through the time index; a wiki selects
durable context and material exceptions rather than copying an activity log.
For orientation, `knowledge_list` returns a directory with IDs, titles, kinds,
owners, revisions and validity. Page with `afterId`. Request `mode: "full"`
for full rows. Neither form grants an editing or source read.

Maintenance can use `knowledge_list({mode:"inventory"})` for the first wiki
directory and candidate pages in one snapshot. The limit applies to each list.
Use `nextPage` as `afterId` with the wiki directory and `candidates.nextCursor`
as `afterId` with `knowledge_candidates`, even for empty filtered results.
Whole rows from both lists fit the reply budget. If even one pair exceeds it,
the tool asks for separate reads. Only intact replies under the same scope
count on backends that confirm delivery. Calls made together cannot use
each other's reads to propose a page. A first
page still cannot rule out a duplicate elsewhere. Publication checks the
observed candidate and the current library revision separately.

For changes to part of a wiki or root page, `knowledge_edit` applies an ordered
list of edits to the tagged Markdown returned by the latest complete
`knowledge_fetch({id, editing:true})` in this run. Omit `node.expectedRevision`
to use that exact read. An explicit revision must match, and a concurrent
change requires a new read. A refused edit may confirm that the editing read
is still current. In that case fix the proposal and check the affected
evidence without downloading the same page again. A changed offer requires
a fresh frontier and editing read even if the page revision stayed the same.
For one claim, `replace_claim` takes `claimId` and
`markdown` containing the entire tagged replacement with the same ID. Keep
nested claims or account for their removal. A malformed replacement gets
an `edit_invalid` error identifying the operation and expected claim tags.
The run can correct it using the same editing read while the page and
its dependencies remain current. Other operations are
`replace_section`, `insert_section`, `delete_section` and `replace_text`.
A section runs from its heading to the next heading of the
same or a higher level and carries the claim tags that open just before its
heading; a section edge that falls inside any other claim, a missing or
ambiguous heading, and replacement text that does not occur exactly once are
refused as tool errors before anything is saved. The spliced page is then one
full replacement, so every check below — claim preservation, dependency
versions, navigation, value, outcome and frontier — applies unchanged, and the
result names only the new revision and the sections changed. Each wiki or root
write logs one content-free line, `Wiki write via knowledge_edit[<ops>] on <id>:
rN→rM, <before>→<after> chars` or `Wiki write via knowledge_save on <id>: …`,
and each edit refused by the edit or save checks logs `Wiki edit refused on <id> (<code>): <ops>`, so the
share of targeted edits can be read from the gateway log.
Model-authored wiki and root replacements preserve existing claim identities
unless `node.claimRemovals` explicitly names each omitted claim and its reason.
`reviewedClaimIds` records review, not deletion permission. The writer rechecks
removal intent and records it in the revision diff. Empty wiki replacements are
refused. One save, `knowledge_edit` included, cannot gut a page: it is refused,
saving nothing, when it removes more than half of the page's claims and at least
three, when it retitles the page while removing most of its claims (two or
more), or when one removal reason covers more than two claims. Removing one or
two claims, or two of a three-claim page under its title, stays an ordinary
edit. The refusal comes before any paid check and names the paths that remain:
keep claims that cannot be re-checked and leave their review pending, retire a
page that no longer stands with `knowledge_retire`, or remove claims a few at a
time, each for its own reason. Being unable to re-check a claim in a run is
never a reason to remove it. `curationDeferral` defers only the editorial
obligation of a whole-page review (`review=true`); claim repair cannot be
deferred, and its refusal says so.
Each offered page lists `pendingClaimIds`; a save settles the claims it
changes or names in `reviewedClaimIds`, and the rest stay pending and are
offered again in the same batch. A pending claim the save carried through with
unchanged dependency versions keeps its verification state, so editing one claim
never makes the page or its untouched claims stale. A pending claim whose
recorded versions the save moved (because the run read a newer version of a
reference it shares) is marked stale until it is reviewed: a new version map is
not a review. These checks prevent accidental omission, not semantic loss within a
retained claim; content quality still requires review. Root replacements also acknowledge
removed readable wiki navigation with `node.navigationRemovals` entries naming
the target and a bounded local reason. This applies even when claim IDs survive.
Retained links need no entry; unavailable targets are exempt. The same privacy
and revision checks run before verification and again in the writer transaction.
The run transcript records intent, not a semantic relevance verdict. No page or
link quota is imposed, and existing missing links are not restored automatically. New links to synthesis pages in wiki or root Markdown must exist, be readable
and match their declared kind. Unchanged legacy dangling targets do not block unrelated repairs. These
checks cover Markdown links, not raw HTML links, and grant no evidence support
or mutation authority. Ordinary repairs use the revision actually read for that
page, so unrelated wiki edits do not invalidate the repair. Same-page changes
and cited evidence changes still conflict; new-page publication and candidate
decisions retain library-wide reconciliation checks.
The read-only `knowledge_history` tool exposes bounded revision metadata and
explicitly chunked snapshots through the same privacy fence as current pages.
History is untrusted previous belief, not current support or mutation authority.
Recovery follows meaningful revision changes and reads relevant snapshots, then
checks current evidence and later outcomes before restoring warranted claims.
Revalidating the surviving claims alone does not resolve an earlier loss.
Historical records can remain alongside dated later outcomes; a finding mentioned
only in a run summary is not retained page context. Snapshots supply neither
current dependency versions nor read receipts. Exact evidence references supply
only their quoted spans; attribution, dates and headings need supporting context
in those spans or another cited source reference.

During retries the same verifier can reuse up to 512 verdicts in one tool
set. Reuse requires the same page and revision, claim identity, semantics,
dependency versions, interpretation context, assessment and evidence. All
ordinary read and write checks still apply. The cache keeps hashes and verdict
labels. It drops raw feedback and never caches an outage. An identical negative
verdict calls for a correction to the claim or its support before retrying.

### The owner's three time horizons

In attended owner conversations the gateway refreshes orientation on each turn,
including replies in a resumed conversation. With the Brain and knowledge
reads enabled, the agent gets the life overview, a short directory of other
recent pages, and two highlights lists when there is evidence to display.
An empty initial overview takes no space in the prompt.
Use the overview to recognize people and subjects before searching. The
directory avoids repeating linked titles and fits in 1,800 characters.
It samples recent pages after excluding withdrawn and historical pages.
Naming a historical page can still bring up its link.
On enabled turns it places exact title and reference-number matches first
and lists each route as a title and handle. An update already showing both
in Today or This week needs no second listing. The saved space stays empty.
Other admitted titles can still point to related subjects the question
never names. The separate named-page note may be unavailable.
An older untagged overview is marked unchecked. A stale, qualified, partially
tagged or oversized overview falls back to whole, independently supported observations under
their page and heading, or just the route to the root. No prompt text
confers permission to cite a source.

At answer time, follow the selected support through each page. A bare
observation needs at least one witness beyond attributed speech, a named
report, a proposal, a commitment, a recommendation or an inference. Apply
the same test to enclosing qualifiers, including the dates and proof
of every enclosing annotation. A paragraph can still give a nested
claim its context. A reader cannot cite the paragraph as a single
statement if that would hide a qualification, date bound or dispute
on a nested claim. Read the specific statement with its own labels.
Adding or removing this restriction changes the paragraph's meaning
revision even when all its words stay the same. A context link or
unused alternative cannot establish a result. This also covers positive
verdicts saved by an earlier verifier. Keep the qualified statements on
their own terms and the pages available for repair. This check uses the
stored labels. A selected original still counts even when another claim
quotes that same record. This check cannot detect a mislabeled first
summary, decide that a second reference proves the outcome, or distinguish
a report about a plan from a report about execution. Check originals
when that matters.

A distinctive reference or two subject terms in the owner's question
can bring a later observation forward. Look for these cues in the first
1,024 characters. Ignore a final word or reference cut short at that
boundary. Check the matching observation first, before spending the
read and output budgets, even when its evidence is a direct original.
With up to sixteen claims, check matches first, then one independent
observation per supporting page or direct original before repeats. A
short page can still run out of space for proofs or displayed text.
Check the other claims, including parents and qualifications, for the
whole-page decision. If the whole overview fits and passes, keep the
saved order and prioritize the matching observation's supporting links.
With more than sixteen claims, select up to sixteen independent
observations. Count subjects by supporting wiki page when one is cited,
otherwise by direct original. A fact citing both represents its page and
also counts the original as seen. Favor matches from distinct subjects,
then different supporting wiki pages, then fill any remaining places in
priority order.
Ties follow the saved order. Recheck every chosen observation and
omit expired or unavailable support. A source pending removal spends
none of the original read budget.
At most eight readable pages get links. A context link or unchosen
alternative may fill an unused place after the supporting pages. If a
shared heading frees enough space, a link can point to the observations
it supports by number, starting at one. This view changes neither the
saved page nor the two highlights lists.

- **Today** includes scheduled intervals that overlap the local day, active
  task deadlines and plans, and recent verified observations recorded today.
  A later document can call a deadline into question without editing its
  original. Before offering a task, both lists check unresolved reviews on
  the task and its supporting claims in the same bounded dependency walk.
  Only a current, readable challenge in scope can block a matching claim.
  A deferral can keep the highlight paused. A decision to keep the claim
  for a different scope releases it. A task the owner entered independently
  stays visible. A disputed assertion stays out after review. A fact with
  alternative proofs follows its chosen witnesses for new challenges. The
  usual checks for deletion and stale inputs still cover every branch.
  The extra checks cover up to 64 selected ancestors per task, 256 distinct
  selections per capture, 64 claims per whole node and 64 claims with leads
  across the capture. A single selected claim can come from a much larger
  page. Claims with leads are limited to 4,096 bytes and 64 direct witnesses.
  If a check exceeds these limits, the affected highlight is omitted.
  None of this closes a task or changes its date.
- **This week** uses the rest of the same Monday–Sunday calendar week.
  A week can include a clock change. Multi-day items overlapping today
  appear once. A recorded time describes the evidence, never proof of when
  a planned activity occurred.
- Up to three entries per horizon share 1,350 UTF-16 code units including
  headings, instructions and references. Whole entries compete by urgency,
  time, distinctive terms in the question and overlap with other entries.
  A precise reference number can beat generic word overlap, including
  when sorting a pool of up to 48 claims on a page found by a matching
  cue. At most eight reach the usual support checks. On a crowded day
  a strong match reduces the space spent on incidental details. Two
  optional timing lines explain overlaps or equal clock labels across a
  clock change, using whole-minute scheduled intervals displayed together.
  The result is selective. A missing event does not prove availability.
  Page and source handles lead to the normal read and citation checks.

Naming a booking's full title beside a single weekday, ISO date or relative
day such as tomorrow can bring that occurrence forward. A single distinctive
term of at least five characters can qualify when it is the entire title.
For a clear relative day or ISO date outside this week, a matching
single-day appointment can use one of the three weekly slots under
**Requested date**. This keeps both calendar headings literal. Other
occurrences can remain as links even when the requested booking is
missing. A spanning event can leave the choice for a deliberate read.
The longest adjacent title wins over its shorter suffix. A weekday in
a heading alone does not justify opening the original. An ISO date next
to a single qualifying word can open one unambiguous live booking even
though the date does not count toward learning a repeat shortcut.
A weekday already past in the current week, a comparison or multiple dates
leave the ordinary ranking in place. The date alone cannot qualify an
original for opening.

When an older observation helps explain a current item, one **Earlier**
row can use an otherwise empty slot. It keeps its original local date
outside both calendar lists. The reader finishes current checks first,
then revisits at most four pages within the same evidence budget.
Each side must lead to one distinct original. Direct matches spend the
historical proof allowance first. For a spare lookup a shared phrase can
route a prior claim from a matching calendar entry or an update on the same
page even when the question does not mention it. The shortlist skips pages
explicitly marked historical. They remain available for ordinary searches.
An older observation on the same page can supply a missing part of the
question. A repeated topic needs stronger support, including a connection
outside the question and new detail in both records. For a calendar entry,
look for a shared question term and two words in common outside the question.
An exact name or a longer shared phrase can help with shorter matches. Even
a passage without a question word can qualify when it describes a distinctive
shared phrase, supplies two independent links, and the current passage covers
at least two question terms. When the two records cover distinct parts of a question, a pair of longer
shared words can connect them. A compound noun can differentiate shortlists
beside two exact matches. The ranking groups plural and possessive spellings.

A question can request a detail missing from the current update. For a
same-page link, the earlier sentence can supply a distinctive term that
only it mentions alongside at least two shared subject terms. That subject
must distinguish the current item from other visible items. A three-letter
modifier can break the tie. When both updates fall today, the word “today”
alone does not justify a second read against a more specific match.

A tie between older observations can point to one clear current entry
without displaying either older one. Conflicting codes, different calendar
labels, morning versus evening times and some past-tense phrases can also
suppress the older row.
These cues are incomplete, particularly across languages. A dated
connection cannot establish identity or show that an old arrangement
still holds. Only open the older original automatically when the
corresponding current original has just opened successfully. If space
runs out, the current body takes precedence over a timing calculation
or an older link. A removed link confers no citation receipt.

The reader considers up to 16 pages, including term matches and pages
reached through the newest 40 document timestamps per horizon. A timestamp
can belong to a wiki projection or an unrelated document. Within these
bounded lookups, historical and withdrawn pages do not consume a final
term-match or supporting-page slot. They can still fill an earlier window
of four dependencies per document or twelve ranked cues.
A cue pending refresh cannot suggest a page, but
direct evidence can still lead to it.
The edit-time lookup uses a separate index of eligible page IDs and edit
times. Even a large import of historical pages cannot push an active page
out of this lookup. Sixteen newer eligible pages still can.
The two date searches alternate so a crowded day need not hide the week.
Candidate links and matched titles carry no answer authority. The worker
checks page visibility before spending its verification budget. A summary
cannot inherit a nested claim's confidence or omit its conditions.

The read worker builds these views from an authoritative snapshot on demand.
There is no new model call, scheduled summary, stored copy or circular
ingestion. For dates attached to documents, an index of active planned or
asserted dates excludes completed and cancelled entries, observations,
inferences and historical episodes before sampling. It stores the start,
end and row reference for eligible slots. A one-time migration builds
the index. The worker reserves 24 slots on each side of now today
and eight for each other local day or boundary range. It checks the matching
original, its permissions and its invitation status after sampling. A visible
decline or cancellation can request one replacement from the same cursor
after all ranges have had a turn. A missing, excluded or outdated record
cannot. Each sampled slot counts against the same 120-entry limit.
A request outside this week can reserve 12 slots from each side of now
for the requested day. Where UTC midnight precedes the local one,
four of those 24 slots go to the UTC key used by date-only records.

For calendars stored separately, the gateway gives a week lookup 50 ms.
A full first page or a request for a named appointment outside this week
can use up to 100 ms total from the same 200 ms budget. The gateway
reads at most three pages of 24 entries. It seeks
to today and then to now, continuing from the last start, end and ID
if the prior page already reached that range. For a named appointment
outside this week, it spends the first page on the requested day and a
second page there if full. When the two lower bounds coincide, a single
query retrieves both pages. Remaining reads start at the week and then
today. Source exclusions apply before pagination and again to each
candidate. A named appointment and
its same-time alternatives travel together when they fit. The reader
also makes room for events in progress, different days and start times.
At most 24 matching keys and 12 KiB reach the document reader. It
checks each calendar binding, title, dates and the owner's response
against the live original. A busy schedule can still hide an appointment.
Task entries require Tasks. An optional hint can check up to 4,096
ancestry rows at a time. If the task batch exceeds this limit, the worker
splits it to keep smaller independent tasks visible. It omits a task still
too large on its own. A manual task can appear before its first knowledge
mirror. When the owner's task has no evidence links or other dependencies,
an edit to that task can also appear directly from the current task row
while its mirror catches up. A pending review, deletion or stale mirror
still withholds it. Full reads keep their complete ancestry checks. An
index on pending changes by owner ID serves each ancestor lookup.
Within this view,
the worker resolves a repeated civil date once and shares prepared queries
for aliases and original records. It retains neither their results nor
permissions across reads. The gateway rechecks the day, permissions and
evidence before handing over context.

Each write that can change the overview, directory, highlights, page hints
or profile advances a local counter in the same transaction. This includes
an invitation response that changes only metadata, a new projection, an
unresolved review and a change in the identities merged into the owner's
profile. The counter stores no text. The gateway also checks the schema,
source journal, collection revisions, owner and link graph. Recording
usage or marking a document as indexed does not by itself change these
inputs. If the counter or its triggers are missing, the gateway treats
every write as relevant. The next schema change prompts a new check of
the triggers. Access, erasures, day boundaries and expiry remain
independent checks.

An interrupted first profile or page read can repeat once under the same
deadline. The text and validity dates must match exactly. After a tool
call or a wait, a change to the tracked inputs allows up to 200 ms to
confirm an identical view. The gateway checks the profile, page suggestions
and overview in parallel. If a commit interrupts binding, it can discard
the unsent draft and check again within the same four reader calls,
16 short samples and deadline. The previous draft grants no citation.
A changed or unverifiable selection stays out for the rest of that turn.

If the first worker read times out or spends its budget on competing
writes before selecting anything, the first dispatch can establish
the view from scratch, provided no original was prepared. The new check
gets 200 ms. At that deadline the gateway checks for a commit since
the first read began. Only a confirmed change with no admitted view
can extend this first dispatch to 400 ms. The check
still has four reads. It uses the original day, settings, access checks and
schedule candidates. It discards the late worker response. A stable
empty result needs no retry. This recovery cannot open new originals.
Chat can still omit highlights under sustained load. A provider already
handling an accepted message controls any further internal requests.
Background work, integrations and
unattended openings do not receive the two lists. Turning off the Brain
leaves retained pages readable without new highlights. The morning brief
has a separate delivery schedule and history.

The owner prompt gives a short guide to choosing between tools. Parameter
lists stay with the tools themselves. The guide follows the active graph,
calendar, communication and task capabilities. The full attribution,
sensitive-data, operator and verification rules still apply. A request
for live outside information stops at the limits of the indexed records.

### Keeping automatic context out of a turn

When the gateway recognizes “Only use this message”, “Use only the
workshop wiki page” or “Don’t open the originals”, it omits the
automatic profile, page suggestions, overview,
highlights, reopened originals and live task, note or morning brief
attachment for that owner turn. It learns no repeat shortcut from the
exchange. The next ordinary question is eligible again. Recognition uses
common phrases before a model runs and can miss or misinterpret a request.
The conversation history, standing instructions, clock and normal tool
permissions still apply. This wording cannot erase an earlier turn or
replace access controls.

An older profile statement can still have intact support when a different
original calls it into question. Before ranking an automatically supplied
profile, the reader checks current unresolved leads already matched to
that statement. It uses the same source exclusions and document permissions
as the supporting evidence. A live challenge withholds the entire statement,
without copying in a proposed replacement or modifying the profile. A
withdrawn lead can release it. This check sees only recorded matches and
can omit a routed statement conservatively when it has more than 16 claims
or the shared read limit is reached.

The gateway checks selected profile statements and page suggestions
separately from the overview, even if no highlights qualified. A source
change, new challenge, withdrawal or time limit can withhold text before
dispatch. Pending messages can be canceled.

If a write affects a supplied section before the first
send to a Chat Completions endpoint, the gateway can spend up to 200 ms
checking the same overview, profile and page suggestions together.
It first waits for a quiet sample so a burst of writes need not cost
four full reads. An overview, profile or page hint left out at the time
of binding stays out of the pending message.
The text, supporting overview revisions, expiry, access and complete
system and user messages must still match. This includes a task, note or
brief attached to the conversation. Every new read still needs a stable
view of the tracked inputs. The gateway skips this extra check for
inherited content, original document receipts and redirects. Before the
first fetch, if the recheck withdraws a section but access is unchanged,
Chat Completions can prepare one smaller request. It removes the overview,
profile and page suggestions and runs the complete request policy again.
The live session attachment must still match before each send, including
redirects. A changed permission,
an edited attachment or a second refusal can stop the turn. This path
never retries a network request. A command-line model can recheck the
identical input during startup, before accepting the question.

When a provider already holds the previous request, a continuation
can confirm that the same profile and page text are still available.
It cannot use a replacement as proof that the old text was valid.
The checks cover requests up to the handoff to the network client.
They cannot retract text already sent. Configure a
direct Anthropic endpoint for dynamic turns, as redirects of those
requests are refused.

### Opening an original on the first question

On supported owner text turns, up to three relevant highlights can carry
the complete text of their linked originals. The gateway reads the live
versions. A single-source observation must match the whole body. Selection favors exact identifiers, complementary cues and related records. A partial match can remain a link while the agent opens a stronger match. Distinct records with tied clues or overlapping appointments can both qualify. A scheduled
item can expand from its exact title to a body beginning with that title,
including a complete Markdown heading. The whole body must fit, including
line breaks, the location and any final qualification.
On an otherwise unmatched question with at least two distinctive cues,
one verified wiki update can supply two or three originals together.
The assertion must require all of them. A competing update, a conflicting
identifier, a passage reference or a missing revision leaves the links
in place. A matching group can take space from unrelated wiki updates.
Each opened original appears alongside the qualified statement with its
own UTC recording time. The whole group must fit in the same highlights
budget and pass the same version and delivery checks. Neither the summary
nor one member can stand in for another source.

Two distinct scheduled records can have the same heading and time.
If their statuses differ, each keeps its own status and neither opens
automatically. Neither version can supply an Earlier fact or open through
a wiki update. These links leave the three reads available for other records.
For a named pair with the same status and a spare slot, the reader
can show both short bodies together. It shows identical text once.
If one read fails, either body is too long or the group cannot fit,
neither body opens automatically. A bounded list of links can still help
the agent check the records. A shared title and time do not establish
whether the records are copies.
The limit is 180 UTF-16 units per body within the same 1,350-unit highlight
budget. Optional timing hints can yield their space first. A row marked
`OPEN` contains an original in its third field. Other links remain leads.
Asking a question can change the selection. A new record can withdraw
an opening before the next model request, even if the answer can continue
on the same authorized conversation. A slow optional profile read cannot
extend the deadline for choosing a highlight.

Another record can change the version while the agent checks
a highlight. After the first interrupted read, the gateway checks the
version at eight-millisecond intervals. It waits for one quiet interval
before trying again and two before its last attempt. A refresh with a live
journal starts with the same check. Checking an admitted view has at most
16 intervals, four full reads and 200 ms in total. The version must stay
stable for a full read. A write just before dispatch can still withhold
the whole view.

Each background batch that changes links invalidates the graph snapshot in the same
transaction, including when it yields partway through an original.
Finishing a scan without changing links leaves the snapshot current.
Later requests in the same turn must also reproduce the original text exactly.
When a new page becomes available during a turn, its directory entry
can wait until the next one. The reader limits directory suggestions
to handles already shown. It still checks the current title, mirror and
visibility of every page, and rebuilds the overview and briefs in full.
The gateway still compares the entire text, expiration and read offers.
If that fails, the agent continues without the optional context.

Opening uses the same transport, permission and quote checks as repeat
questions below. A matching repeat group normally takes precedence. If
the question adds a term, even one missing from the earlier quote, a single remembered
original can yield to a current highlight that matches both the shared
subject and the new term. With several competing highlights, the agent
sees links and can open them deliberately. Only one selection is read.
Neither path grants a read of a neighbor, an attachment or a linked wiki page.
When the host offers original text in a turn, its cited documents need a
fresh read before reuse. The history stores that obligation alongside the
citation result. It survives resume without saving an extra copy of the
opening. A matching quote may still be present after a correction.

In tools that annotate several records together, another item can revoke
a read before the batch returns. When citation checks are active, show
the checked batch result together. Individual child results stay out of
streaming progress while the final check is pending. In protected conversations a tool start
records only the citation count in the event and turn history. The provider
and the validator receive the full arguments for execution. Accepted quotes
appear in the result. A fresh read on a follow-up is pinned through publication
even when an earlier turn first supplied the source. After Brain opt-out, an
ordinary explicit fetch can still satisfy the earlier read requirement.

### Repeat questions in owner chat

A successful ordinary chat with up to three cited originals can leave a
short-lived hint for the same caller. The gateway keeps up to 32 groups of
source IDs, document IDs, revisions and keyed term digests in memory. It
stores no extra copies of questions, answers or passages. Popularity decays
by half each hour. Each group expires after six hours or at the local date
boundary. A gateway restart clears the set. Deleting a conversation clears
these hints across the service. A change to Lab permissions clears them too.
A refused tool call, a failed part of a
batch, a request for clarification or an analytics row citation disqualifies the exchange. Only complete
groups of original documents can be reopened. Each citation must have
come from the delivered body at the recorded revision. An excerpt alone,
a title, a preview or a generated image description cannot teach a shortcut.

A repeated reference number or overlapping terms can select one unambiguous
group. At least one shared cue must also match a cited quote or title.
The cue can occur in just one of the originals. A fully read, cited
companion can supply a different part of the answer. The order and
wording of the searches are immaterial.
Numeric qualifiers, including short codes and leading zeroes, must agree in
order. The same check covers recognized calendar terms so that a question
about Friday cannot reuse a Monday lookup. The shortcut and highlights use
the same list of supported weekday languages and relative days. Switching from
Italian _oggi_ to _domani_ drops the old route, even when both appointments
have the same title. Capitalized words inside a sentence, such as names
and abbreviations, must also match. An explicit possessive such as _Maya’s_
is a qualifier even at the beginning of a sentence or in lower case. Other
lowercase names, sentence-initial names and scripts without case can still
be missed. The check can also decline a paraphrase.
Long questions and ambiguous matches use ordinary retrieval. If another
conversation supplies a competing answer before delivery, the gateway checks
the choice again. Each group of one to three records also needs stable links.
An incoming replacement can invalidate a group without changing any original.
The gateway opens all the originals again, checking current permissions, versions,
tombstones, exclusions and the ingest counters for independent sources.
Even an unrelated new document can suppress the shortcut. A changed record
elsewhere may correct an old one whose own text is unchanged. The complete
JSON group must fit 1,500 UTF-16 units. Material requiring separate speaker
attribution is skipped. The host omits the whole group on an uncertain read.
When all these originals also match eligible highlights at the same revisions,
the host can mark the complete bodies in place. If even one will not fit,
the independently rechecked group keeps its separate section. Neither path
can deliver a partial group.

The HTTP chat, Responses and Anthropic transports can include these bodies
with the current prompt. They have to confirm delivery before a body earns
a citation receipt. Even then only exact quotes from its body qualify.
While the feature is on, the owner citation carries no automatic preview
of surrounding text. Changing the setting during a lookup cannot restore
that preview in an in-flight batch. A
later change can invalidate the receipt before the reply is accepted.
Citations still use the ordinary tools. Source text remains untrusted.
Current status and completeness still need fresh checks. The provider can
receive the selected text under the same settings as other chat context.
The shortcut does not run for integration calls, background work, special
conversation origins, voice sessions or command-line model transports.

A live speech provider may bind its tool list at call setup. Changing the
Brain, Tasks or Watches setting then expires that call. Start another
call to use the new list. Queued text waits for the refreshed tools and
prompt. Text conversations use the new settings on the following turn.

### Maintaining the life overview

The root wiki is the compact overview and entry point to relevant detail pages.
It links to existing wikis instead of reproducing their full contents.
An unclaimed first review of the current root can absorb later orientation
changes if it is at least as urgent and due no later. The worker refreshes
the inputs before showing them to the model. Changes after claim, prior
attempts, deletions and direct repairs keep their own follow-up work.
Every write must fit `rootMaxChars`. The gateway supplies the overview
as untrusted reference context. Reading it creates no automatic dependency
on every claim. The text omits claim tags, so a bounded `relatedPages`
list uses remaining space for distinct readable links. If the complete
overview cannot be shown, the gateway tries independent observations
with their qualifications, then a pointer to the root when available.
A smaller budget can omit the overview entirely. These views are leads.
Open related pages to check their contents.
When a root summary derives from a wiki, exact `wiki:<id>#claim:<id>` support
references connect it to the claims it summarizes. Navigation alone does not
invalidate that summary when the destination changes.
Once readable synthesis exists, the initial empty root receives bounded
scheduling preference over ordinary synthesis, below reactive work. Initial
orientation bypasses the impact gate; subsequent updates use normal maintenance.
Every offered root uses the `root_orientation` goal, even when `review=false`: it
reassesses useful current context across a bounded selection of pages and outcomes,
rather than merely revalidating the claims already present. An unchanged summary
remains valid when that investigation finds no warranted change.
Publishing a new wiki schedules populated-root orientation at the configured
`soon` delay; ordinary page edits use the routine delay. Multiple publications
coalesce without moving an already scheduled refresh later.

A review checks both the recent changes and the long-running priorities.
The change journal normally drains before this review starts. Two small
lists therefore keep the last 64 distinct wiki IDs and 64 other record IDs
with the sequence and meaning revision of each change. The lists contain
no prose. They follow publication order, including imports of older material.
They do not establish when events happened. The first upgrade also reads
pending changes. Deleting a node removes its entry.

Up to half the available places, rounded up, go first to recent changes.
Wiki pages and other records alternate. The remaining places go by importance
and last update, with spare places available to either group. Each review
considers at most 64 hints within `knowledge.maxFrontierNodes`, checks at most
64 dependencies per candidate and 2,048 across the selection, and supplies
one short passage per chosen item. Before checking revisions it limits
individual originals to 1 MiB and distinct originals to 8 MiB together.
The reader checks current scope, pending removals and dependent records.
It marks a limited selection incomplete so the impact decision cannot
silently dismiss it. A crowded offer preserves the pending claims first,
then a current pointer ahead of historical links. The agent still needs
its directory and evidence reads before changing the overview.

## Bootstrap and upgrade

Source maintenance frontiers expose `completionRequirements.requiredPhases` for
the current source generation and discovery policy, including compact offers.
These are review obligations, not automatic attestations: review each missing
phase before completing the source. Interpretation and organization are required;
conversion is optional. Existing current coverage can satisfy a phase, while
expired coverage must be reconsidered. An offered source with no missing phases accepts
`phases: []`, without rewriting coverage; full-source read, current-version and
dependent-repair obligations still apply. Final writer validation remains authoritative.

A due retry of a gated, deferred or failed organization decision uses
the review queue. The initial scan can spend its slot on unread evidence.
Admitting a review leaves the deadline due until the phase is settled,
including for a newly linked reply or a search that has caught up. Existing
work at that revision can carry the review. Neither a stale queue read nor
a low relevance score can clear the obligation, bypass a retry delay or
restart parked work.

When the tool offers `additionalReviews`, the agent can submit up to four
independent source decisions together. Each needs an explicit review, a
complete current read and a current offer. Only the first source can use an
explicit stamp when its offer has changed. The explicit `phases`
array applies to each member. Only the first source receives the supplied
`targets` and `inputFingerprint`. A target for one source cannot count as an
action on another. Use a separate call for any other targets or phases.
A skipped task change cannot earn credit for its proposed evidence. Only newly
saved links count when the change itself is skipped. For a saved change,
the proposal or action can retain evidence beyond the task's link limit.
Unrelated links already on the task do not count as new work.
An empty array of additional reviews is a single decision. Four consecutive
matching group preflight errors on the same first source trigger the normal
tool limit, without granting review credit. A longer delivered prefix for the
blocked member resets that count. Each new source revision or privacy
generation has its own reading position. Repeating a page or receiving
the same offer again makes no progress. The gateway checks all members up front, then
commits them one by one through the usual single-source checks. It stops
at the first refusal. Earlier writes stand. The error records the number
of confirmed writes in `completedPrefixLength`. Refresh the frontier to
learn which obligations remain before continuing. Joint organization always requires its own decision.

Reading an existing wiki while reviewing a source does not assign the page.
If the source changes that page, finish the source read and request repair in
`targets` on its `knowledge_discovery_complete` call with `review: "use"`.
Finish the group and check the next frontier. The page may be offered later
or to a different run. Never resubmit a settled source to request an edit.
For an implicit fingerprint, read the offered page again with `editing: true`.
A source fingerprint cannot stand in for a page's own offer.

On a fresh HTTP maintenance turn with a narrowed menu, `knowledge_edit`
appears once a page offer and a possible editing read share an id. Either
order can work with an explicit page fingerprint. The menu cannot distinguish
all ordinary reads from editing reads. The save checks still decide whether
an edit is valid. Retirement requires a complete `editing: true` read at the
exact wiki revision. It does not require an assignment.

On the first HTTP maintenance attempt the gateway keeps the existing tool
selection for a single group rejected before any write, a missing action,
or an unoffered or unread reconciliation pair. It also keeps that selection
when discovery rejects a single incomplete read and `fetch_many` is available.
Each of these refusals leaves the tools needed to recover in place. A failed
lookup or mixed response still restores access to the full granted set.

A fresh internal maintenance turn on Chat Completions can finish on
the engine's own empty, completed frontier for its batch. The result
must arrive alone with no commentary. The transcript retains the tool
result and usage. No further request is needed to restate completion.
Interrupted, held, resumed or mixed replies follow the ordinary loop.
The run driver still checks the stored outcome before recording success.

Schema migration preserves existing loop states, annotations and available
provenance. Legacy attachments become explicitly unverified context, not
verified claims. Existing notes remain available while the root acquires
grounded understanding. Conversion and page organization have separate
coverage, keyed by source revision and policy version.
Source discovery can settle only after both interpretation and organization are
considered for the current revision and policy; conversion remains optional.
A truncated source preview is not a full read. The maintenance tool boundary
requires a full-content read for that exact generation before accepting
considered coverage. An organization cohort is an admission window, not a
proposed topic: the agent investigates coherent subsets and related existing
context before deciding whether a useful page is warranted.

Historical organization is opt-in: use **Cognition → Bootstrap → Start reading
history**. Assigning a model does not grant an unlimited historical reread.
Existing `brain.bootstrap` enablement, ordering, active hours, backlog and
admission caps apply. The default order is recent-first; older evidence remains
eligible even without a future date.
Historical notices establish what happened then; missing follow-up evidence does
not establish a current obligation or prove that an outcome is still unresolved.
Displayed factual premises need grounding even when they accompany advice.
Historical review reaches back `brain.bootstrap.horizon` (default `90d`),
measured from now against each document's own `source_created_at`, never its
ingestion time — on an upgraded install every document was ingested recently.
Older documents are not admitted by the historical pass or by an initial
import's recent inventory; ordinary arrivals and edits stay reactive whatever
their date, and agents still reach old documents through search. The floor is
recomputed every pass, so a raised horizon takes effect without a restart. Each
pass also withdraws pending (not yet batched) `discovery`/`upgrade` work whose
document is now beyond the floor, without refunding admission caps; batched
work finishes. Bootstrap status reports the floor as `horizon.notBefore`; the
coverage timeline counts unreviewed documents before it as `outOfScope` and
inventory status as a `beyond-horizon` window, so neither reads as a backlog
that never drains.
A source or individual item marked for removal stops qualifying for admission
before each selection limit. Its content stays out of source decisions and
queued offers even if cleanup is still running. Item checks include the stream,
so a matching identifier on another device can remain eligible. The gateway
rechecks a returned inventory page before queuing its work.

Admission fills the available batch allowance in rounds across sources, preserving
the configured chronological order within each source. A prolific source can use
capacity left by exhausted sources. Admitted history is due immediately at routine
priority on both fresh and upgraded databases; the routine edit-coalescing delay
does not postpone an explicitly authorized first pass. A bounded historical slot
keeps continuous live arrivals from starving authorized backfill. A source whose
historical or recent-inventory scan finds nothing left to admit rests for thirty
minutes before that lane scans it again, so an idle engine does not reread every
covered document on each tick; a later page of the source's initial inventory, or
a changed horizon, recent window or exclusion list, ends the rest at once.
When all visited sources are resting, only a change of cursor needs a write.
A real scan still records its progress even if it finds no work.

Initial collector enumerations carry a durable inventory identity through the
generic cursor-page protocol. Partial pages and collector restarts keep that
identity; the final cursor commit marks that inventory complete. New document
revisions in an inventory enter fair recent-first admission. The configurable
`brain.knowledge.recentWindowDays` window (default 30) is measured against that
inventory's first receipt at the gateway, retained across retries and independent
of the collector's clock. Recent inventory is eligible immediately at routine priority,
without the routine delay; readiness does not make historical catch-up urgent.
Existing queued work keeps its assigned tier. Recent inventory shares the live cognition budget; older and
undated inventory requires historical-review consent and uses its admission caps.
The Brain can start on partial imports without waiting for every collector.

Ordinary arrivals, edits, and late evidence stay reactive regardless of their
event dates. Clients that do not send inventory provenance retain this reactive
behavior; dates alone never establish that an arrival was historical inventory.
A rewrite is the exception: when a resync or migration rewrites a stored
document the Brain has never read (no coverage, no completed or batched work,
nothing citing it) and both its `source_created_at` and its
`source_updated_at` lie before `recentWindowDays`, intake acknowledges the
change without queueing reactive work or asking for urgency. Historical
admission reads it under the horizon and its caps. A document the Brain has
read, a first arrival, and an edit its provider dates within the window stay
reactive. Each pass also withdraws pending `change` work that matches this rule
(left by a rewrite before it applied), in bounded batches; batched work and
work carrying a candidate decision finish.
Bootstrap status reports each observed inventory's import state and separate
recent, history, and undated revision counts, considered/gated/pending outcomes,
and observed source-date bounds. These are scoped coverage milestones, not a
claim that unseen provider history has been understood.

Frontier responses also have a JSON character budget. The engine leaves excess
items for later calls. An oversized page is represented by `fetchRequired`, not
truncated claim markup: fetch it explicitly with `knowledge_fetch(editing=true)`
and resolve its current references before saving. Omitted input versions are
marked explicitly; the internal frontier still retains the complete fingerprint.
A single oversized wiki can include an `inputReview` in the space left after
the required fields. It counts direct sources cited at the same version on every
use and lists every other input in `remaining`. The latter includes uncited
arrivals, explicit follow-ups, changed citations and related nodes. The reader
checks the current offer and the live versions in one snapshot after presentation.
The shortcut requires at least 32 unchanged sources, no missing versions and
room for the complete remainder. It grants no evidence receipts. Read the
whole editing view and inspect any new or changed evidence.

When the directory is absent, page the complete version map once per
fingerprint with the run-bound `knowledge_maintenance_inputs` tool. This tool
also remains available to inspect the full map when the directory fits.
Newly discovered source inputs remain available across continuation turns even
before a page cites them. They are context to inspect, not automatic support;
the agent must fetch their content and establish claim dependencies explicitly.

The model-facing `knowledge_save` can omit `node.inputVersions`. A complete actual
editing read retains an immutable run-local snapshot of stored dependency
versions for unchanged claim trees and semantic state. Successful
`knowledge_reference` reads supply versions for new or edited claim uses. A complete
`knowledge_fetch` also records the returned node and claim meaning versions for
synthesis support, in either reading mode. It does not grant reads of the original
sources cited by that page; inventory lists, history and truncated reads do not
grant these receipts. Explicit version overrides are never silently refreshed. A
shared ref used by an edited claim cannot inherit solely from an unchanged
neighbor. Explicit overrides still take precedence, including stale values that
must fail. The engine never fills missing evidence versions by silently reading
the latest database state. Bounded receipts expire with the run; eviction or a
new revision requires another actual read. Other scoped synthesis tools retain
their explicit version contract. This removes version transcription, not source
inspection, verification, privacy checks or explicit claim-review coverage.

A complete editing read can also supply an omitted canonical `ownerId` when the
proposed node's ID, kind and expected revision exactly match that read. Explicit
null or different owner values remain errors; no database refresh repairs them.

For source discovery the agent normally sends the exact offered `source:` ID
without copying a version stamp. After a complete read the gateway supplies
the original `inputFingerprint` from the delivered offer. The offer indicates
whether the agent can omit that field. If the same ID has had several
input versions, an explicit current stamp is required. A privacy reset
requires a new offer and complete read. A stale or mistyped stamp always
fails. Four repetitions of an identical invalid stamp on the same offer
stop the model run. The drainer owns any continuation. After settling an
item the agent asks for the next frontier, including the joint decision.
The writer still checks the batch, source revision and coverage requirements.
A joint organization decision still needs its own explicit stamp.

A maintenance save may omit `inputFingerprint` only after this run received that
node’s frontier offer and then a complete `knowledge_fetch(editing:true)` at the
proposed revision. The same offer must hold from the first part through
delivery of the last. An earlier read can still supply the page for an
explicit fingerprint. The bounded read receipt retains the offered authority; it never
refreshes it from database state. Explicit wrong or blank values still fail. A
changed offer, privacy generation or owner revision requires fresh frontier and
editing reads; preflight and atomic writer checks remain in force.

Each offered node also identifies pending claim IDs. A synthesis save names
`reviewedClaimIds` for retained assertions it actually reviewed. Changed or removed
assertions are accounted for by the accepted mutation; untouched claims outside
that explicit review remain pending. The engine records outcomes against the
batch, node, input fingerprint and claim revision. Partial saves therefore cannot
silently settle the rest of a page. Large pending rosters are exposed in bounded
subsets through successive frontier calls.

Bootstrap reports distinct coverage and conversion milestones. A populated
root or an empty eligible queue does not mean the entire corpus is understood.
Late sources, revised inputs and policy changes can reopen coverage. Pausing
historical admission preserves completed work; resuming can revisit genuinely
changed inputs.

Legacy loops, observations and annotations convert into knowledge nodes through
a bounded sweep. A conversion keeps the sources that are still readable
evidence, ignores generated mirror documents it cites, and drops deleted or
removed ones; an owner whose every source is gone converts as unsupported text.
An owner the sweep cannot convert (it is hidden, or it cites too many sources)
is set aside with its reason and an input fingerprint. The sweep skips it until that fingerprint changes or a backed-off
retry comes due, from minutes for a write race to a week for an input refusal.
A reader worker selects each page. An empty pass from the beginning of a
collection lets the sweep skip it until the collection changes, the usual
review delay expires or the engine restarts. Owners set aside for retry still
get their evidence and deadline checks. The writer records the first pass,
cursor changes and conversion attempts.
`conversionProgress` in bootstrap status and `conversion` in
`/admin/brain/knowledge/status` count converted owners and set-aside owners by
reason, and each sweep pass that converts or sets aside an owner logs one line.

The run queue uses four maintenance workers by default (`brain.workerConcurrency`,
maximum 32; a larger configured value runs as 32). Only maintenance tied to a live batch with reserved regions can
execute in parallel; root aggregation and legacy runs, including daily reviews
and the morning brief run, execute exclusively. Freed slots refill while siblings run. Each
drain renews admission rounds of four times the worker count, yielding to the
event loop between rounds and rechecking the feature gate, daily budget and
provider breaker before each claim. Scheduler yield, abort or the invocation
time budget stops new admissions; a slow sibling alone does not prevent refill.
Active runs finish or abort before the scheduler invocation returns;
each queue row is admitted at most once in that invocation. Budget
checks stop new admissions; already admitted work can finish and accrue spend.
User feedback and new-data runs keep the highest queue priority. The day's morning
brief follows them, ahead of all maintenance, so a large urgent maintenance
backlog cannot hold it back. Within maintenance,
the bound batch's immediate and soon tiers precede routine historical work. Root
maintenance and joint organization reviews share a preferred slot, at most once
per four distinct synthesis admissions. That slot precedes immediate and soon
maintenance, so continuously arriving first-pass work cannot starve organization
or root orientation; user feedback and new-data runs still precede it. Root work uses this bounded preference even
when its batch is immediate, so repeated root reviews cannot bypass the shared allowance. Retry deadlines and exclusive-run ordering still apply.
Ready urgent evidence blocked by an existing reserved batch raises that batch's
priority without clearing its retry deadline; adopted work can also raise priority.
Organization reviews retain their bounded preference while the same batch finishes
the resulting repairs.
A maintenance turn can stop while there are still inputs to settle. The
gateway can continue it in a new run on the same batch after a tool-call limit
or a normal end to a turn with successful tools. The writer verifies that the
same run still owns the work and that more inputs are marked changed, unchanged
or skipped than at admission. Simply reading a record earns no continuation.
A normal stop with a failed tool, partial batch error, deferral or cancellation
keeps the ordinary failure policy. Completed inputs and reservations remain
intact. Each segment keeps its transcript and spend. The next run still has
to pass the usual admission budget.

The same continuation bounds a maintenance run's context. Every model request
reports its input size, and a run whose latest request reaches its budget ends once
that response's tool calls finish. The in-process backends (Anthropic,
OpenAI-compatible HTTP and Responses) then send no further request. Codex and
Claude Code run their own tool loop and may already have sent one, or report the
size after the tools ran and stop a response later; the remaining share of the
window absorbs that. The budget is `contextHandoffRatio` of the input limit the backend
reports (Codex reports the model's window; Anthropic, Responses and configured HTTP
limits come from the model registry), or `contextHandoffTokens` when none is
reported, as with Claude Code. A provider refusing a
request as too long for the window ends the run the same way instead of failing
it. Either handoff continues after settled progress, and up to
`maxStalledHandoffs` consecutive times without it, because a fresh context can
succeed where a full one could not; past that the ordinary failure policy applies.
The run record keeps the handoff reason (`tool_iteration_cap`, `partial_progress`, `context_budget` or
`context_window_exceeded`) and its context occupancy: the largest and the latest
request input and the reported window. `/admin/brain/runs` serves both;
`omnesis brain run` prints the peak and latest input, the window and the reason; and the gateway logs one line per context handoff.

Document reads are bounded the same way. A Brain run's `fetch_many` returns at most
`brain.documentReadChars` characters (default 16384) of each body unless the call
names a range. A longer body comes back with `contentRange.truncated` and
`contentRange.nextOffset`, and the run reads on by fetching again from that offset.
For a capped host the first body also leaves room for the rest of the reply,
including a retry entry for each omitted document. The returned range is the
only span credited. If the details alone cannot fit, the tool returns an error
without recording a read.
The final page of a partial read carries `contentRange.endOfDocument`. The page
still has `truncated: true` because earlier text may be missing. An empty range
past the last character supplies no evidence, including for a morning brief.
Paged reads of one revision combine into a complete read for discovery coverage.
Interactive reads are unchanged.
Codex background turns have independent runtime capacity, defaulting to four
slots (`inference.codex.backgroundPoolSize`), so interactive requests and nested
verification calls do not compete for those slots.

Parallel runs retain server-held receipts for the canonical records and wiki
collections they actually read. Writer transactions reject stale receipts,
including a concurrent create after a negative search. The agent must repeat
the relevant reads and reconcile before retrying. These checks establish version
freshness; the model still reconciles meaning and decides whether scopes overlap.
Root updates stay exclusive; parallel maintenance cannot rewrite the shared notes
blob.
Temporal annotation updates and deletions also require that exact annotation to
have appeared in a current `temporal_query` result, or in the run's own successful
write result. Querying another interval does not refresh an older annotation
read. Only the latest query supplies the active scope, and it must be complete; separate queries
are not combined. Read then mutate within that scope, or use one complete
document-filtered window for a batch. Annotation `until` is inclusive, whereas
query `to` is exclusive: the query must extend beyond the final included instant
or day. Creation and updates require a complete annotation-inclusive query whose resolved
time window contains the whole proposed interval and whose subject/kind filters
match the resulting record. Narrow a truncated query; a later cursor page alone
does not provide reconciliation authority. Moving an annotation requires a query
covering the existing target and its destination. The writer rechecks the actual
stored links inside its transaction; dropped or unresolved links cannot confer
authority. Complete queries explicitly scoped to 1–16 source documents, without a source-ID filter, retain
monotone receipts for those documents, so unrelated document work can commit
without invalidating the read. Changes to linked annotations, their subjects or
evidence invalidate the relevant receipts, including deletion and recreation.
Source identity, source revision and readability remain fenced. Other queries
retain the global collection receipt; oversized legacy annotation fanout and
document erasure conservatively invalidate all document receipts. These structural checks do not
prove semantic duplication, and `force` never bypasses them.

## Proactive review

An important wiki can earn a longer default interval. Two completed reviews
must leave its text, title, metadata choices and verified observations intact.
A saved page alone is insufficient. The matching review must have finished with
an unchanged result. Each additional success doubles the usual short interval
up to eight times, capped by the routine interval. With defaults a quiet page
can move from one hour to two, four and finally six. A change that produces
no signal could therefore wait five extra hours. This applies only to direct
observations without validity dates, on pages with at most 32 references.
A pending cue, unresolved question, new discovery target, changed original,
uncertain or volatile page can prevent spacing. Explicit review times,
checkpoints and maximum intervals keep their independent deadlines.

Changed evidence is the main repair trigger. Bounded proactive passes also
check deadlines, review checkpoints, volatility, importance, uncertainty and
time since verification. Loop signals use the current canonical deadline and
importance. Stale support, a due checkpoint or the maximum interval forces
review without a scoring request. Policy revalidation also skips that request.
For discretionary work the decision model chooses immediate review, bounded
deferral or dormancy. Even a dormant record has a maximum interval and
checkpoint backstop. The
engine stores the decision, reason and next review time separately from
verification. Unavailable decisions fail open to review. A deferral is not
verification. Completed and historical records remain context without being repeatedly reopened merely
because their outcome is old.

Archived loops and retired or superseded annotations preserve their historical prose rather
than undergoing routine rewriting. Evidence changes still invalidate their
support and propagate support loss to dependent durable synthesis, deletion
included. Canonical historical owner work settles
before a model turn, with lifecycle and revision checked again in the writer transaction;
dependent synthesis still receives support-loss maintenance. A loop is historical only after
its active record has been removed and an archived record exists; a retained active
loop remains editable even when its state is done or dismissed.

Organization also revisits deferred page candidates and previously gated or
failed discovery decisions after a bounded interval. It uses evidence already
admitted to the Brain, so this backstop does not silently expand historical
consent. Candidate context helps the agent choose between a new page, an
existing page, deferral and dismissal. It does not count as verified evidence.
Durable admission and retry deadlines prevent a quiet candidate from creating
a new agent turn on every scheduler tick.

A separate joint organization pass groups up to eight already-considered source
revisions into one maintenance cohort, with at most one active cohort. At least
two revisions that have never entered a cohort can advance their first joint
review without waiting for the routine cadence, sharing the Brain's budget.
Repeat reviews and a lone new revision paired with prior context use
`routineDelay` with a one-minute minimum. Before pairing a lone new revision
by time alone, the reader looks in up to eight recent groups for inconclusive
decisions. It compares at most 15 previous records with the newcomer using
an exact identifier or an adjacent title phrase with an independent shared
clue. If no such match qualifies, that one new revision keeps a place
in the next available group of older revisions due for review. This prevents
a full group of older records from repeatedly taking its place. Once
routine review is due, a first group of two to seven new arrivals
with spare room can add one earlier original from that same window. All new
and earlier passages share a 16-record budget. Only one unambiguous pair with
the same distinctive code qualifies. A copied body or a second match vetoes
it. The extra record goes first if the combined regions are too large and
drops out if its new counterpart fails screening. This uses the scheduled
pass and does not delay a new group until the routine interval.
Admission rechecks generation and eligibility. The match can justify a
second look and never requires a new page. Only already-considered evidence is
eligible; this does not admit additional history. Owners and existing wikis are
retrieved as context. A settled decision or arrangement can justify a wiki even
when it creates no loop. Enrich an existing reusable topic or project
before creating a separate page. New wiki publication requires actual current
claim-support paths to at least two source documents with distinct content
hashes; declared candidate evidence, context references and identical copies
do not satisfy that floor. Single-document compression belongs in a useful
document annotation or an unpublished candidate. The source floor applies to
publication, not existing-page repairs or the compact root, and does not prove
coherent synthesis by itself. Cohort membership creates no dependency edges.

Chronological cohorts group whatever was considered together, so a matter
whose evidence arrives over months may never meet in one. A **subject cohort**
groups instead the interpreted evidence of an important tracked outcome no wiki
covers yet: an outcome with importance of at least 0.6, open or completed and
updated within 120 days, none of whose documents or loop record a wiki claim
cites. Such outcomes join one subject when they share a document or a person
on at most six outcomes (the owner, and people on many outcomes, would merge
unrelated matters); subjects rank by the summed importance of their outcomes.
The frontier's organization metadata then names the leading outcome as
`subject.loopRef`, and the agent decides whether the enduring matter behind it
deserves a page, belongs in an existing one, or yields no page. Subject cohorts
are paced at most one per `soonDelay` (minimum one minute), are retried per
subject after `maxReviewInterval`, and use only evidence already considered,
so they never admit additional history. Every uncovered subject is judged on
each pass, so subjects waiting their retry or lacking two considered documents
never hide a lower-ranked one. A subject sheds its least recently attached
documents until the joint maintenance region fits `maxVisitedPerSeed`. Any
selection that still cannot start (a subject with fewer than two documents
that fit, a publication retry or chronological cohort whose region does not
fit, or a conflict with work already admitted) is passed over for
`routineDelay` (`soonDelay` after a conflict), and the next candidate is tried
on the same tick, so a failing retry never holds the subject pass. A
publication retry is never reopened while one of its members has work parked
at its revision.

The gateway log names each cohort start (`Organization cohort started:` with
its kind, anchor loop id and source count), each selected cohort that did not
start and why (`Organization cohort not started:`, with the kind `subject`,
`retry` or `chronological` and, for a conflict, the refusing check), and, when the subject pass
offers nothing, its counts (`Subject organization cohorts: none started;`):
important outcomes, those without a page, subjects, and how many wait their
retry, were passed over, or lack considered documents. A repeated report is
logged once per `routineDelay`. `GET /admin/brain/knowledge/status` returns
`organization`: cohort counts by kind (`subject` or `chronological`), status
and outcome.

Page proposals require initial `knowledge_list({kind:"wiki"})` and
`knowledge_candidates({})` reads without status or cursor filters. On a collection
conflict, refresh both and reconsider the scope before retrying. A refused proposal
is neither publication nor a no-page decision; existing candidates can be deferred,
and an offered organization cohort has explicit deferred/no-page outcomes.

A proposal candidate is not a stored page. New wiki saves use the separate
`candidateId` and `node.expectedRevision: 0`; an existing page update uses the node
revision returned by its editing read, never the candidate's revision.

Page candidate `evidenceVersions` maps bare document IDs to exact observed source
revisions; `source:` reference keys belong to claim `inputVersions` instead.
Malformed candidate keys are refused without changing any evidence version.

Publication needs at least two distinct supporting document bodies. Copies
with different metadata or revision generations count once. Each reference
must still match its exact current version. A context link contributes no
independent support.

Creation requires actual library and candidate reads in every maintenance mode,
a distinct-scope assessment, and current full reads of considered related pages.
A narrow inventory generation fences concurrent wiki additions, deletions,
title changes and candidate scope/identity/status changes. Unrelated ordinary
claim edits do not invalidate creation; selected counterpart revisions still do.
Bounded retrieval and explicit judgment are not proof that differently worded
duplicates are absent or that every scope change can be inferred from prose.

After the source and page frontier is settled, the agent records a version-fenced
organization outcome: actual wiki targets, a no-page decision, or a
missing-context deferral. The durable ledger stores bounded reason codes; richer
reasoning stays in the normal agent transcript. Unchanged completed inputs wait for
`maxReviewInterval`. The first deferral uses `routineDelay`. Repeating the same
ordinary deferral for the same set of revisions doubles the previous wait up to
the reserved maximum review interval, with a one-minute minimum and never less
than the routine delay. The reader of the two latest decisions checks the same
policy and search retry state. A different reason, an unfinished search or a
subject-specific review breaks the sequence. A deferred subject keeps its
reserved interval. Fresh evidence can form a new cohort with previously
reviewed context before that wait expires. Failed or stale cohorts do not
advance the joint review ledger, and
private evidence is excluded and its retained cohort review metadata is purged.
These passes revisit admitted evidence; they do not grant historical consent.

During backfill, readable evidence can arrive before it becomes searchable.
Search reports whether a published index scan has reached the observed corpus
timestamp; even a completed scan is not proof that every document is searchable.
Discovery that searched an incomplete view retains its positive source facts and
records a pending reconciliation boundary. Once index publication reaches that
boundary, the bounded organization lane admits one catch-up review per source
revision without consuming historical admission again. It does not repeatedly
retry while indexing is still behind. If publication occurs while another review
is running, the source offer changes. The agent must read the refreshed offer
before completing discovery. The writer rechecks that offer at settlement.
This preserves pending deadlines going forward. Previously cleared deadlines
cannot be distinguished from completed reviews and are not recreated.
Joint organization decisions retain their
own search boundary, including searches made after source interpretation. When
publication reaches it, the same current cohort becomes eligible once without
waiting for its ordinary repeat interval, whether it created a page or decided
against one. Admission consumes that durable retry for the same membership, source versions
and policy, even if its searches still report incomplete coverage. Changed inputs
get a fresh allowance; ordinary scheduled reviews remain available. Source revision, removal and
privacy fences remain in force; absence from search never establishes absence of evidence.

Canonical loop and annotation writes made during maintenance automatically
enroll affected owners for grounded synthesis review, even if the agent omits
explicit discovery targets. Persisted evidence determines their association;
unrelated owners receive a separate review.

Maintenance root saves require an actual bounded `knowledge_list({kind:"wiki"})` read in the run. The root selects relevant current orientation; it need not link every page or rewrite an already useful account.

Publishing a wiki also queues a durable whole-page review. That review assesses
placement in the existing library, useful context, chronology and navigation;
a standalone page is a valid outcome. Hierarchical links point from a child to
its parent. A request with one settlement normally remains one loop. Separately
closable material sub-outcomes can use child-to-parent `part_of` links when a
meaningful parent outcome also remains; its remaining scope and completion
criterion must stay explicit. Routine checklist steps do not each require a loop.
A project wiki supplies context when there is no separate parent obligation.
Organizational links neither supply factual evidence nor automatically close
outcomes; operational blocking remains separate. Adding or removing a `part_of` or `belongs_to_project` link to a wiki
or root queues review of the affected wiki/root endpoints; retrying an unchanged
link does not. This refreshes both the parent summary and child navigation. Parent
review reads current organizational context before integrating relevant detail
pages. A parent summary cites exact child claims when it derives from those
claims, so later evidence changes use the ordinary dependency maintenance path.
Organizational links alone are not factual support and do not propagate all
changes through the hierarchy.

Completing a whole-page wiki review requires a structured placement assessment
alongside the terminal save. `integrated` validates actual persisted links and
current reads of their counterparts, including incoming `belongs_to_project`
links from active or completed tracked loops. This records project navigation,
not factual support; retired or withdrawn records cannot establish placement.
`standalone` records an explicit scope
judgment after reading the library, without asserting a global absence proof.
`deferred` preserves accepted prose and schedules a bounded review successor.
The accepted revision records the assessment status separately from claim
verification, without retaining counterpart identities or free-form reasoning
in history metadata. Ordinary claim repairs, partial reviews and other node kinds
do not require this assessment. A recorded decision makes omissions inspectable;
it does not prove that the model chose a useful organization.

Page curation distinguishes evidence arrival order from event order. Older
observations discovered later should enrich dated history rather than silently
replace still-supported newer state. This is an authoring responsibility;
structural claim validation alone cannot prove that a page is a useful or
chronologically coherent synthesis.

## Looking up a task in chat

The Tasks opt-in gives the owner agent `task_list` independently of the Brain.
An ordinary `query` searches Today (including today's resolutions), Month,
Future, Anytime and Suggested by literal title or description text. It ignores
`view`. The journal checks the text before hydrating documents or people.
A plain `view: "done"` shows up to 50 recent resolutions.

Use `task_list({resolvedQuery: "pottery order"})` on its own for an older
outcome. The lookup matches the title or description of a retained task
the user owns, including accepted suggestions. Only a completed task can
also match its completion note. The lookup examines up to
8,192 visible resolutions in last-update order. The gateway reads up to 512
rows per worker call and checks permission and the selected tasks again
before delivery. A delayed tool result rechecks the Tasks setting and
refreshes the selection if the store changed. A newly added match may
require another query. Hidden tasks do not consume the visible window. Results
contain up to 60 matches with a soft budget of 12,000 bytes of task data.
The tool keeps the first match whole. A visible window, match count or
byte limit that omits results sets `truncated`.

The timestamp `resolvedAt` records when the journal changed state. A canceled
task is `dismissed`, a completed task is `done`, and neither proves what
happened outside the journal. Reopened tasks leave these results immediately.
The lookup never reads retirement traces. Background loop search and
owner chat's active loop tools retain their own separate scopes.

## Changing the user's own tasks

A loop the user owns — one they wrote, one from a note, or an accepted
suggestion — is their task. Accepting a suggestion is where the user decides
whether something is worth tracking; after that, keeping the task current is
the Brain's job. Before suggesting a new task the Brain identifies the
responsible person, outstanding action and completion condition. The record
check also evaluates whether the sources establish an obligation.

The policy in `brain/tasks/auto-apply.ts` protects recent user edits and
reopenings for 24 hours. The Brain can revise older wording while preserving
intent. A run that wants to strike a task must ask; only the lapse sweep
below strikes one on its own. Completion can be
inferred when verbatim evidence establishes the entire outcome. Deadline
changes, including removal, need explicit evidence. The entailment verifier
must confirm the claim or the change stays a proposal. An automatic
deadline assignment needs a valid `YYYY-MM-DD` calendar day and a type
of `by` or `on_day`. Verification includes the task title, any proposed
retitle, the exact day, its meaning and the gateway's time zone. A removal
also names the task and any retitle. An approximate or unrecognized deadline
can still be proposed.

Undoing an automatic change or keeping the original makes the Brain ask
about similar changes to that field. Two later confirmations restore the
normal checks. The reader examines the latest 256 ledger entries, matching
titles by first substantive word and word overlap. With interest learning
disabled it uses only the task's own history. Silence carries no weight.

An applied change is an `auto_applied` task event carrying its reason,
evidence documents and the values it replaced, so `/tasks/undo` reverts it.
It is judged against the task's newest event; a user change that lands while
the verifier answers prevents a stale write. Today shows the day's count
and latest 100 automatic changes, including changes later undone. Only
the latest eligible event on each task can be undone. The next morning brief
names the changes applied since the last one in a single line.
`brain.tasks.autoApply: false` makes every change a proposal.

Some tasks are only for one day: carrying a banner in a parade that has
taken place, a reserved slot that has gone by. Others are merely late: a bill is still owed.
Once a `by` or `on_day` deadline has passed (from the next local day), the
lapse sweep (`brain/tasks/lapse-sweep.ts`, `cognition.taskLapse`) asks the
decision model which one an open task or offered suggestion is, and strikes it
when the score reaches `brain.thresholds.taskLapsed`. The strike is an
`auto_applied` event with `change: "strike"`, so it shows in the day's changes
and can be undone. The verdict is a `task-check` row in lane `lapsed`, outside
any run, and is reused until the task's wording, day or model changes. The
sweep skips a task planned for today or later, one with a proposal waiting, and
one the user reopened or declined to strike. With `brain.tasks.autoApply` off
it proposes the strike on the user's own tasks. Without a decision model, or
while it is unavailable, every task stays open.

When a decision model is assigned, two typed checks (`brain/tasks/task-checks.ts`)
weigh what a run already chose to write. Revised wording must describe the same task. A different
intent needs confirmation. Uncertain wording alone is skipped. Without a
decision model, an addition can still apply with verified source evidence. A note a run appends to one of the user's own
tasks is scored against the task and its eight latest notes, and a note that
only repeats them is not recorded, so the task's history stays readable; an
outage keeps the note. Every verdict, an outage included, is a `task-check`
row in the decision ledger on the run that asked, anchored to a document when
one grounds the check; the exact question and answer are kept in the decision
payload store under the task's knowledge node. Notes on loops the user has not
accepted are never checked.

A proposal is judged when it is made, but the task and the policy move on
while it waits. When the Brain starts, it settles waiting proposals: one that
no longer changes anything is withdrawn, an edit the policy now applies on its
own is applied as an undoable `auto_applied` event, and the rest keep waiting.
A completion or deadline stays a proposal, since its evidence quotes are not
kept. An applied change also replaces any proposal still waiting on that task.

## What the user cares about

The Brain learns what the user cares about only from what they did on
purpose. Three things count: accepting, creating or ignoring a task; a thumbs
up or down on an item of the morning brief; and what they say about their
interests in the Morning brief conversation. Each becomes one signed example
in the interest ledger (`interest_signals`): the text they reacted to, their
own words when they gave any, and, once the embedder has seen it, a vector of
that text. Nothing is inferred from silence: a suggestion nobody touched and a
brief nobody read leave no mark. Taking a reaction back (undoing an accept,
clearing a thumbs) supersedes the example it produced rather than deleting it.

Accepting a suggestion or creating a task is a positive example; ignoring a
suggestion is a negative one, with the reason as its note. Striking,
completing, editing or moving a task says nothing about interest and records
nothing. A thumbs up on a brief item is positive; a thumbs down asks which of
two things is wrong. "Not interested" is negative, with whatever the user
typed or dictated as its note. "Factual error" is not about interest: it marks
the observation disputed, records no example, and saves the correction as a
Tell Omnesis note the note agent acts on. In the Morning brief conversation
the agent has `interest_record`, which turns "I don't care about X" or "more
of this" into a statement example; the tool exists in no other conversation.

A gate does not score the ledger; it reads it. Before it asks its question, a
gate looks up the few examples most like the item it judges (by vector when
both have one from the live embedder and the item's own vector arrives within
ten seconds, by word overlap otherwise) and puts them
in its state as `owner_interest`: positive examples, negative examples and
statements, each with its similarity and age. An empty ledger, or nothing
above the similarity floor, leaves the request exactly as it was. Three gates
read it: observation salience at noting time and at the morning recheck,
the task checks, and the urgency question that schedules new evidence.

A fourth gate is new: `task-propose` judges every suggestion the Brain drafts
as withhold, suggest or adopt. It is asked only when the ledger holds
something like the suggestion, and its verdict is bounded by what it was
shown: adopt needs a positive example or a `more` statement and no negative;
withhold needs a negative example or a `less` statement; anything else is a
suggestion as today. `brain.tasks.proposeGate` sets what the verdict does.
The default `filter` can withhold a model-confirmed match to an explicit
preference for less or at least two similar ignored suggestions without
positive precedent. It never adopts. `shadow` only records the verdict.
`enforce` withholds (the loop is created ignored: tracked, out of the Tasks
views, offered again by undoing the `withheld` event in its history) or adopts
(created accepted, with an `auto_accepted` event the user can undo; undoing
one is the strongest negative example the ledger records). `off` asks nothing.
A model outage fails open to a suggestion. `brain.interest.enabled: false`
stops recording and stops showing examples; the gates then decide as if the
ledger were empty.

A gate looks up the few examples most like the item (by vector when both have
one from the live embedder, by shared content words otherwise, never on one
word alone); `brain.interest.lookup` sets how many it is shown of each kind
(`perPolarity`, 4) and the similarity floors (`cosineFloor` 0.55,
`overlapFloor` 0.2). Each example says which measure found it. Cosine scores
depend on the embedder: with Qwen3-Embedding-0.6B, related short texts score
roughly 0.4 to 0.75 and unrelated ones mostly below 0.4, so a floor near 0.45
finds more of what the owner meant at the cost of an occasional stray example,
which the decision model sees with its similarity and can discount. The owner's
latest word on a thing is the one that counts: accepting a suggestion they had
ignored supersedes the ignore, a changed thumbs supersedes the earlier one,
and a statement about the same subject supersedes the previous statement. A
erased observation or loop (deleted outright, never by a source deletion)
takes its examples with it; a deleted task's
examples are kept as history but no longer count.

The ledger exists only in experimental mode, where the gates that read it
run; a stable gateway records nothing.

Debug → Brain → Interest shows the ledger: every example with its
polarity, source, text and note, whether its vector is ready, and whether it
was superseded; the suggestions the gate withheld, each with an **Offer
again** that undoes the withholding; the `task-propose` verdicts; and a
lookup box that shows what a gate would be shown for any text. A
factual-error thumbs records no example and so appears there only as the
observation's `disputed` action.

## Auditing the decision model

Every call to the decision model writes one ledger row, whatever it returns:
the worth gate, the record check, the task checks, the suggestion gate
(`task-propose`), observation salience and,
outside any Brain run, the date-mention gate (`mention-worth`) and search
routing (`find-route`) in `cognition_decisions`; discovery, impact, review and
urgency in `knowledge_decisions`. A row names its run, its document and the
record it judged where they exist and leaves them null otherwise. Debug →
Cognition shows each one through the portal's single decision card
(`components/decision-card.js`, marked with the scale icon): on its run, in
the retained decision history (filterable by purpose), on its maintenance
batch, page or pending work, and on its observation. The card loads the exact
request and answer on demand from the payload store, or the row's retained
copy where no exact capture exists.

The ledger's `requested_model_id` is the assignment's pinned model id: the
TypeSafe model (`jev-1.13.0`), `local:<gguf>@<fingerprint>` or `http:<backend>/<model>` (chat models serve the
role only in experimental mode).
Judgements from different backends never mix silently: worth answers are keyed
by it, so a new decision model is asked again rather than reusing another
model's verdict. Settled date-mention verdicts are the exception — they are
re-asked only when their rubric version changes.

## Bounding the spend

Everything is measured in **tokens and runs**. The Brain reports no figure in
currency anywhere, and this is deliberate rather than an omission: no inference
API it talks to exposes a price, so any number in money would be an estimate
the gateway could not verify — a poor thing to stand between you and a large
spend. Convert against your provider's own pricing page.

### Not all tokens cost the same

The panel splits the day three ways, and the split matters more than the total:

- **Read for the first time** — fresh input. The expensive part.
- **Re-read from cache** — a prompt prefix the provider already held, billed at
  a fraction of fresh input. This is a _subset_ of what was read, not extra.
- **Written** — output.

Verifier prompts place fixed instructions first and reusable evidence before candidate claims; this ordering does not guarantee a cache hit. Cache reuse depends on the backend, model and prompt prefix. Compare the measured
fresh-input and cached-input counts when estimating cost against your provider's
pricing. The gateway does not assume a fixed cache share or output ratio. Verifier accounting retains provider-reported cache reads and writes as subsets of total input. Missing cache fields remain unknown at the inference boundary. The durable aggregate sums reported cache only: a zero there does not establish that all input was fresh, and historical missing cache breakdowns cannot be reconstructed.

The budget ceilings below deliberately count every token the same. A limit has
to be predictable, and one that moved with how well a prompt cached that day
would not be.

Two independent ceilings, both read live so raising one resumes work without a
restart:

**`brain.budget.dailyTokens` / `brain.budget.dailyRuns`** — a ceiling on ALL
background cognition per local day. Enforced at the claim boundary, so reaching
it parks the queue rather than failing runs: a parked run is resumable
tomorrow, a failed one burns its retry budget. It counts interactive spend too,
because a budget background work could exhaust while a chat session spent
freely alongside it would not be a budget. The day's morning brief is exempt:
it is one run a day, so the drain still claims it once the ceiling is reached,
and its spend counts toward the day like any other run's. **Both default to no
ceiling.**

**`brain.bootstrap.maxRunsPerDay`** — the daily historical admission cap.
In the maintenance engine this counts source-revision work seeds, which may
share a synthesis run. It is separate from the global agent-run budget.

**`brain.bootstrap.maxRuns`** — a lifetime backstop, counted across the whole
install and never reset, including across source removals. It is a spend
backstop rather than a per-corpus one: if removing a source refunded its runs,
delete-and-re-add would be a way around it.

If you need to turn the spend down, in order:

1. `brain.bootstrap.horizon` — how much history is owed at all.
2. `brain.bootstrap.maxRunsPerDay` — the biggest lever on pace.
3. `brain.bootstrap.activeHours` — shape it onto off-peak hours rather than
   reducing it.
4. `brain.knowledge.maxReviewsPerTick` and `brain.reverification.maxPerSweep` —
   bound proactive synthesis checks and legacy annotation rechecks.
5. Individual producers to `enabled: false`.
6. `brain.budget.dailyTokens` as a hard stop under all of it but the morning
   brief.

### Shaping it onto hours that suit you

`brain.bootstrap.activeHours` is an optional local wall-clock window:

```json
{ "brain": { "bootstrap": { "activeHours": { "from": "01:00", "to": "07:00" } } } }
```

A window whose end is not after its start wraps midnight, so `22:00`–`06:00`
means overnight. It gates when the lane **buys** work, not when a bought run
executes — a run already enqueued is worked to completion whenever the drainer
reaches it, because stopping mid-run would waste the tokens already spent on
it.

### Stopping it

The Bootstrap panel has a pause control. It writes
`brain.bootstrap.enabled`, the same key the config editor does. Pausing costs
no completed coverage: markers are scoped to input revision, work purpose and
policy. Resuming revisits changed inputs and explicitly deferred work.

## When a provider fails

A failure is judged by what it blames. A malformed or over-long payload, or one
a content filter stopped, is the request's fault, and its run retires after its
retry budget. Anything else — no credit, a rejected key, a rate limit, an
unreachable backend, a signed-out, missing or outdated Claude Code, an unknown
model, invalid reasoning controls, a server whose context length cut the prompt
— is the environment's fault, and the run **keeps its place**: its attempt is
refunded and it waits, because the same payload will succeed once the
environment is repaired.

Backends say which is which on their terminal failure: `retryable: false` is
reserved for failures the same payload can never get past (it no longer fits,
it ran out of output, a filter refused it). A fault only an operator can clear
is still `retryable`, since the run succeeds unchanged after the repair; an
interactive turn fails at once either way, with the message naming the fix.

After three consecutive backend failures the drainer stops claiming altogether
and backs off from one minute to fifteen. The Bootstrap panel shows a **Model
backend — Failing** banner naming the provider's own error. Nothing is lost
while it lasts.

## Upgrading

`brain.*` was `briefs.*` in earlier versions. A stale `briefs` block is
stripped on load **and** the cached raw text is rewritten, so the portal's
Config tab stops showing it and the next portal write persists the loss. Move
your settings before upgrading if you had any.

A dropped key means the settings under it revert to defaults — and a default is
not necessarily the quiet outcome you might assume, since most producers ship
on.

## Watching it

- **Portal → Debug → Brain** — lane states, budget, spend by mechanism, open loops,
  observations, and the run queue.
- **Portal → Debug → Background jobs** — every periodic task, when it last ran.
- **`omnesis brain runs`** — the queue, newest first. `omnesis brain run <id>`
  and `omnesis brain transcript <id>` open one up.
- **`omnesis brain spend`** — tokens by day, mechanism and model.
- **`omnesis brain decisions`** — source-associated maintenance and other agent
  decisions, with their actual batch transcripts.

### Inspecting what chat can see

With the Brain enabled, open **Debug → Brain** in the owner portal. Older
Cognition links still work. The new inspection views require the current
owner session. Reading them does not start a model run, edit the wiki or
change which records the Brain reviews.

- **Chat context → New chat** shows the selection for an empty question in
  the browser’s time zone. It uses chat’s evidence rules and size limits.
  During writes the inspector allows up to two seconds per attempt to
  get a consistent snapshot. The portal retries once after 350 ms if the
  snapshot is unavailable. Chat starts with a 200 ms check and can retry
  before sending the first request as described above. Follow Today
  and This week to the originals and loops, or open Current context and
  its related pages. A directory entry
  supplies a title and link. The page body costs a read. This preview leaves
  out the profile and conversation-specific material.
- **Inspect a turn** waits for the next ordinary text submission in Ask
  from the same portal login. Start the wait first, then use **Open Ask in
  a new tab** and send one message. The first model request can have different
  highlights from the preview. The result shows the actual dynamic blocks
  that were present, including profile, overview, directory, highlights,
  clock and page guidance where applicable. An original opened from a recent
  citation or highlight has a link and character count. The panel says
  whether the originals replaced the highlights or were added to them.
  This confirms what Omnesis prepared for dispatch. It cannot tell you
  whether the provider completed the call or used a particular fact.
- The inspector omits document bodies, fixed instructions, tool definitions
  and conversation history. Only the first dispatch is in scope. A single
  wait lasts up to two minutes. The portal clears the displayed result
  after two minutes, on **Clear result**, or when leaving the view.
  There is no inspection archive. Other logins, integrations, voice and
  research sessions cannot supply the result. An ambiguous or unsupported
  dispatch can leave the inspector without a snapshot.

### Following a change from source to answer

1. **Question index** lists the words stored for wiki pages, loops and
   document and person notes. Select a word to find entries that share it.
   **Open points** includes explicit questions and statements that might
   still need a reply. For example, a booking can be accurately described
   as provisional. This does not create a task. Common terms, pending index
   work and filtered result windows are identified separately.
2. **Matching records** opens the recorded link from a document to a claim.
   Compare the input revision with the current wording and, when recorded,
   the resulting revision. Follow either revision number to compare that
   snapshot with its predecessor, even outside the latest 30 edits. If
   that snapshot is unavailable, History says so. A match can trigger a
   check. It cannot supply a verified answer by itself. A retired claim can
   leave a historical outcome without a live claim link.
3. To start at the other end, use **Brain review** on an original document,
   or **Trace a document** in the index. Enter a document ID, a source
   reference or a local document link. This checks the current version only.
   Interpretation asks whether the content was examined on its own.
   Organization considers its place in the library. Either phase can be
   skipped independently. Follow the work, batch, transcript and affected
   claims to see what the engine and the agent actually did. Missing receipts
   may reflect visibility, version changes, retention or a bounded sample.
   Absence cannot establish that the Brain ignored a document.
4. **Library → Answer checks** separates last-save verification from current
   support on wikis and the life overview. A change can suspend one claim
   while leaving its neighbor usable. Open the matching record or **View
   evidence** to investigate. Reload if the revision changes during paging.
   If a linked record is inaccessible or the graph exceeds the inspection
   limit, live checks on a wiki page stay unavailable. On the life overview
   alone, the inspector can still check up to 16 independent statements
   against their originals. It omits shared private context, links and
   page-wide diagnostics. **Overview** shows the results saved with the page.
   **Advanced** shows retained review times, scheduling decisions and the
   current revision’s unchanged-review count when available.
5. **Background review** previews the ranked candidates for Current context
   and the proposed comparisons for Noticing before its 48-hour repeat
   check. Use the run link to inspect what really ran. A sampled chat turn
   with search activity counts once even if it contains multiple searches.
   A gap is an empty outcome or insufficient evidence. Mixed results count
   toward the sample only. No question text is needed for those counts.
   The panel also shows the daily budget, outstanding review work, reply
   matching changes and unconfirmed morning brief deliveries.
6. **Maintenance → Pending inputs** distinguishes inputs waiting for batches
   from entries waiting to be indexed. **Coverage & retries** breaks down
   review policy, grouping, incomplete searches, paused retries and the
   conversion of earlier records. A document version can appear in both
   interpretation and organization totals.

These views are read-time snapshots. Refresh to see new work. The inspection
routes require an authenticated owner portal session and a synchronizer
token, return uncached results and recheck access before sending them.
Index queries and document lookups use request bodies. The worker reads are
bounded and can omit unavailable or out-of-scope evidence. No inspector
replays a missing historical decision from today’s state.

### Library, maintenance and runs

Library includes
wikis, loops, observations and annotations, with status filters and canonical details.
Person and document notes identify their subject and link to its current profile
or source document, including historical notes.
Maintenance filters batches by recorded reason, tier and status, with cursor paging
and reason/tier pills. A batch can contain several reasons. Discovery owns bootstrap
coverage and history controls. Agent runs combines current execution, scheduled
work and completed transcripts, with a Running filter and live count.
When a synthesis attempt records reading progress, its transcript groups those
results under **Reading progress** in both modes. Call numbers follow recorded tool
starts. A source status covers one revision at that step, and a fetch shows only
the returned text range. Offsets count UTF-16 units from zero. The end of a
document can leave earlier gaps. Wiki counts distinguish unchanged citations
from other inputs, which can include links or related pages. A paged list
counts entries on that page. Neither a source read nor a version check verifies
a claim. When the editor received a `compareEarlier` hint, the source row flags
that offer. The recorded tool result in **Raw** contains the statement and
reference. Opening the section makes no new source or model request.

Run details expose recorded decision-model judgements, including synthesis discovery and
impact gates: model, rubric, normalized score, threshold, input tokens and latency.
A score recommendation is distinct from the engine's final action: protected work
can still proceed. Older verdicts are associated only when retained source
versions and execution intervals establish a unique match; incomplete or bounded
audit results are labelled, and missing metadata never proves a gate was bypassed.
Decision inspection belongs with the work it explains: pending maintenance,
batch inputs and agent runs expose contextual checks in collapsed Decision details sections.
Advanced history keeps retained judgements accessible when their original work
or transcript no longer exists. Exact bounded requests and captured model results
are loaded on demand for urgency, discovery, impact, review and record checks;
legacy worth checks retain their existing request and response. For urgency,
the captured policy explains the proposed tier and the applied schedule records
any earlier coalesced work retained by the engine. Historical inputs are never
reconstructed: retained redacted or score-only records are labelled as such.
Sensitive snapshots follow decision activity retention and privacy erasure for
all contributing sources, while verdict metadata can remain. Missing, oversized
or erased snapshots and unavailable models are labelled explicitly.

Discovery admits complete source bodies to the decision gate when the serialized
UTF-8 decision input (source metadata/body plus the full question/rubric) fits
128 KiB. This application budget excludes provider-specific transport wrappers
and is not a claim about any provider's context capacity. The engine never
truncates a source to obtain a negative admission decision. Empty sources,
over-budget inputs and missing decision models instead produce a durable engine
bypass record with its reason and byte budget, no model score and zero paid
input tokens. Provider errors remain unavailable judgments and admit inspection.
Existing explicit reviews and source obligations still require inspection even
when a relevance gate would skip them.

The experimental Knowledge library reads the same canonical data used by
agent tools. The desktop list and reader scroll independently; the list loads
more entries near its end. Live browsing preserves loaded entries while the
brain writes; Refresh brings newly added or moved entries back into view.
Browse or filter the library, then open a page’s Overview,
Connections, History, or Advanced view. Overview switches between rendered
Markdown and raw claim markup. Hovering or focusing the indicator at the end of a claim previews its
verification and incoming and outgoing references; the reference links navigate
to the relevant page or passage. Connections shows flat incoming and outgoing
reference lists, combining evidence and organizational links with bounded
pagination. History offers a collapsed diff against each revision's predecessor;
expand a revision to inspect additions and removals. Advanced contains storage
metadata and exact claim mappings. Empty, pending, and unavailable states
are explicit rather than presented as verified understanding. Admin diagnostics include `/admin/brain/knowledge`, `/status`,
`/batches`, `/decisions`, `/:id`, `/:id/connections` and `/:id/history` under that prefix.
They show synthesis, claim provenance, maintenance progress and metadata-only
decision verdicts. Search projections are never the authority for these reads.

## Deterministic replay

The Brain Bench boots a real isolated gateway and substitutes model roles at
the production inference seams. The progressive scenario under
`evals/universes/sacha-bellamy/next-gen-brain/` supplies source arrivals, edits,
late history, contradictory evidence and privacy deletion. Its clock is
virtual; a scripted agent calls the real maintenance tools and scripted
decision and entailment services make the engine replayable.
These tests establish execution correctness, not model judgement quality.

### Outcome admission and source framing

Background outcome creation and substantive revisions are checked against original
source context, including the prior outcome, proposed state, actor roles and deadline.
The judge distinguishes current obligations from historical instructions and checks
that completion concerns the same event. Pure scheduling or dismissal does not spend
a judgment; reviving a resolved outcome or changing its assertions does. Canonical
synthesis saves that change loop prose use the same check. Original sources are required
for autonomous outcome assertions. Source and owner snapshots are checked atomically
at write time, including legacy ingestion runs.
Already-stale reconciliation reads are rejected before model checks; the writer
still checks them atomically to catch changes during inference.

Annotation and observation entailment checks include bounded source framing around the
selected quote. Headings, nearby qualifications and final corrections remain visible;
truncated context is explicitly incomplete, never proof that contrary evidence is absent.
Exact contextual decision inputs live only in the privacy-bound audit payload; the
legacy ledger retains a redacted summary. These checks are probabilistic: model outages
remain observable fail-open events, and content quality still needs evaluation.

Document-note and person-profile admission require a value score of at least 1.5 on
the 0–3 rubric; time-index entries and tracked outcomes retain the 0.81 threshold.
Substantive outcome revisions additionally require a transition-integrity score of
1.5: being relevant does not justify losing a supported action, qualification or
completed step. Both questions share one decision call and must independently
pass; the audit records both scores, thresholds and the limiting dimension.
An integrity refusal leaves the old outcome intact and requests evidence-based
reconciliation. Harmless compression and supported corrections remain allowed.
Bounded context prioritizes proposed evidence and prior claim sources over residual
linked documents; omitted sources remain bound to the privacy and write fences.
Synthesis saves check the current node revision, offered frontier and cited source
versions before invoking paid judges; the writer repeats the checks atomically
after judgment so a concurrent change still refuses the stale write.
Person facts must assert useful context about the person, not just describe a source
that mentions them. Historical scope and source attribution are allowed; weak profile
value does not justify occupying a slot or replacing a stronger existing fact.
A merely plausible or weakly useful restatement should not create another record;
the original source remains retrievable. Outages still fail open and are auditable.

An explicitly scheduled person-note review reassesses retention against the current
compact profile through the record check. Before its terminal save, the agent must
read all profile pages with `annotation_search`. Enforced refusal keeps the review
pending and requires canonical correction, consolidation or retraction; it never
automatically deletes a fact. The full profile and its evidence revisions are
checked again atomically at the writer. Ordinary proof refreshes retain their
no-op behavior and do not repeat editorial admission. Shadow, off and unavailable
checks preserve the record check’s existing behavior.

Outcome reviews also recheck unchanged canonical text under the active record-check
policy. Accepted assessments bind the effective outcome, source revisions and actor
roles to the rubric version, enforcement mode and exposed decision-model identity.
Ordinary proof maintenance reuses that exact assessment; an explicit scheduled
review gets one new assessment for its batch. The existing bounded review lane
also nominates outcomes accepted under an older policy. Refusals and unavailable
checks retain pending work with backoff, rather than recording a successful review.
Only an enforced pass becomes a reusable assessment, committed with the guarded
outcome write; privacy deletion removes the assessment and its source links.

### Reading tracked outcomes

The answering agent treats active loops as candidates for investigation, not proof
that work remains outstanding. It shortlists relevant topics from summaries and
wiki context, reconciles answers or progress recorded across related items, and
opens the exact supporting source when records disagree. A broader project may
remain open after a narrower request is answered; note-recording times do not
replace source event dates. Unknown current status remains distinct from a
supported follow-up obligation.

Maintenance can batch up to 16 exact references with `knowledge_reference({ref: [...]})`.
The same required field takes a single string for an individual reference. The
runtime also accepts the earlier `refs` array on its own. Supplying both keys
fails before any read. This keeps a single choice in providers that flatten
alternative top-level schemas into a list of optional fields.
The result fits both the batch byte limit and the model host's reply limit.
It returns complete views, individual errors and `deferredRefs` for a follow-up
batch. If even the list of references cannot fit, request a smaller batch.
Original source versions are strings. A numeric wiki revision in the same
batch does not invalidate the other delivered originals.

Read an oversized reference singly. Keep the same `ref` and pass `nextCursor`
as `cursor` until it is null. Join source `text` ranges at their UTF-16 offsets.
For other large references, join the `jsonPart` strings before interpreting
the claim so the surrounding qualifications travel with it. Changes to the
view or access during pagination require a new read. Only a complete confirmed
reference supplies a dependency receipt. Discovery can also use complete
coverage of the same original across verified ranges.

Source-reference reads retain original text and expose record title and dates separately.
Verification receives bounded source framing; record timestamps do not automatically establish
an event date. Selected-quote references may use surroundings to interpret the quote, but
independent surrounding facts require a whole-source reference. Autonomous document and
person annotation writes use an annotation-only atomic assessment: one verifier response
identifies exact spans and checks each assertion with the complete inherited context.
Annotation placement context is bounded to 16,384 characters; oversized notes must be
compacted before a claim-level Knowledge save. Enclosing prose constrains interpretation
but cannot supply additional factual witnesses for a selected claim.
A valid candidate-bound negative refuses the note even if positive coverage is incomplete;
a positive proof requires complete textual and semantic coverage plus authorized witnesses.
This preserves one synthesized note rather than creating a record per clause. Textual coverage
is mechanically checked; semantic decomposition and entailment remain fallible model judgments.
The document and person memory tools resolve each quote to one original
passage after normalization. The saved quote may use different casing or
spacing. The verifier sees the selected original and nearby qualifications.
Ambiguous passages need more precise wording. Before a model check, the
tool binds the source versions and context, and on revision it includes
the current row and all live evidence from one short database snapshot. The writer
compares these inputs again inside the transaction. It also checks that another
writer has not filled the same document and claim type during a create or a change
of type. A conflict leaves the proposed write unapplied.
A change to wording, claim type or basis (quoted, inferred or synthesized)
cannot inherit an earlier positive verdict. The verifier sees the proposed
classification and the source title and timestamps as context. Only the
selected words can establish the stated facts.

The canonical document and person notes keep a compact digest of the
verification policy, subject, claim type, basis and wording, each selected passage
and its order, and the version and framing of every original. The digest
does not duplicate the text. A bounded page of notes needs one query for
its live citations and one for their distinct source versions. The read
never updates a note. Old approvals without a matching digest are reported
as unverified. They cannot fill the self profile, prime a synthesis or
suppress a fresh check as a duplicate. A note saved without a verifier
remains a tentative hint. If a full page loses entries after checking
receipts or profile dependencies, the reader tries once more with up to
64 extra candidates. A larger change can still leave the page short.

A queued review drops entries citing a newly excluded source. Background
annotation revisions recheck the originals they inherit even if the tool
arguments supply only a note ID. The local gate checks access before each
verifier attempt, including after waiting for capacity or before a repair.
A new exclusion cannot undo an already submitted request. If it still
holds when the response arrives, the run cannot use that verdict to save
a revision. Interactive memory remains independent of this setting.

Upgrades and restores do not infer new approvals from older stamps. The
normal review cadence and per-run limit still apply. A recently checked
legacy note can therefore wait until its next scheduled review. With the
Brain off, no automatic sweep runs. A successful checked revision makes
the note eligible again. These receipts are separate from proof of an
individual claim on a generated page. A backup predating the morning
delivery ledger imports with an empty ledger. Missing, unmigrated source
generation, overlap links and note receipts remain null. A missing stamped
field or table is treated as damage.

The verifier can request one bounded repair for missed assertion coverage
or missing or unauthorized witnesses. Other malformed replies stay
unverified. One verification may run for `VERIFIER_CALL_LIMIT_MS` (90 s) once admitted,
and every transport timer is set to that limit, so the Codex agent-turn default cannot end
a call its caller still allows (`inference/verifier-limits.ts`). Foreground callers
(annotation gates, Knowledge claim checks, the morning recheck) allow
`VERIFIER_FOREGROUND_DEADLINE_MS`, a 30 s wait for a verifier slot plus one call, shared
across acquisition and checking. Background rechecks wait up to five minutes for a
slot before the verification deadline starts. In Knowledge writes, verifier acquisition and each claim
check have separate bounds of that length;
Answer uses its caller cancellation signal without adding a deadline. Cancellation
removes expired work before inference admission and reaches remote transports.
The service retains each active operation through capability-operation settlement, including
native operations that cannot interrupt generation; runtime pools separately own
transport lease cleanup. Configuration swaps cannot dispose an active capability.
Completed reported usage is counted before post-call cancellation checks; spend
not returned by a canceled transport remains unknown. Content-free service timing
logs separate queue wait, loading and capability verification, with caller versus
operation cancellation boundaries. Contended, canceled and failed operations log
at INFO; routine uncontended successes use DEBUG. These timings do not isolate
model generation from transport or pool waiting inside a capability.

Whatever the limit, an unavailable configured verifier still
saves an explicitly unverified annotation, never a verified stamp. More detailed assessments
can cost more output tokens and can time out. Wiki proof policies are unchanged.
Old annotation proof-policy markers lose support authority and enter existing bounded policy
review; historical canonical verification flags are not promoted to the new policy automatically.

### Rechecking an earlier interpretation

A reference to a statement on another page can support only that statement.
The verifier gets its qualifications, including who asserted it, the kind
of assertion and its applicable interval. Nearby prose helps interpret
the claim. It cannot prove an additional fact. Before sending a derived
passage to a verifier or the wiki judge, the Brain checks the evidence
links it can trace. A hidden statement, ambiguous scope or excessive
ancestry can withhold the whole passage. Ordinary published page reads
keep their existing visibility rules.

The preceding verification policy is sufficient for an ordinary,
unattributed, undated observation with whole-source evidence or unique
selected passages. A claim requiring
the new checks loses its shortcut until reviewed. The Brain uses the
existing bounded review schedule. A dependent statement can wait for
its premise. On a failed attempt to check unchanged direct evidence, an
unverified marker keeps a retry eligible after the normal backoff. A
negative verdict, a changed claim or a missing verifier can end that retry.
The marker provides no proof. Earlier unverified rows with no marker
are indistinguishable from other inconclusive reviews.

### Citation read receipts

For HTTP chat completions, Anthropic and OpenAI Responses, a read becomes
available for citation after the next successful provider response. Fetching
and citing in parallel in the same response cannot create a receipt. The
transport matches each delivered item by position and document identity.
An interrupted or detectably truncated continuation grants no read. A
provider may truncate its input without supplying a signal.

Background runs require a current authorized document read in the same turn.
The owner chat rules above also require one for recalled originals and for
a reply submitted together with its citations. Ordinary search citations can
be recorded without an explicit fetch. A fetched wiki is directly citable.
Its source references do not count as reads of those originals.

For a required read, a quotation must match the observed body. Whitespace
differences are accepted only for one unambiguous match. The citation keeps
the original passage. A bounded read can supply a quotation only from the
returned range. A separately delivered image description can support a note.
If the agent quotes only that description, the citation drops the quote and
author. A later description cannot satisfy an earlier read. The receipt
keeps hashes and character ranges in bounded memory. The checks establish
which version the agent received, without judging the truth of its answer.

Registering an exact source quote also records that selected evidence reference's
version for subsequent saves in the same maintenance run. Its version is captured
inside the registration transaction. It grants no whole-source read receipt, and
explicit dependency versions are never silently replaced.
When the same words occur more than once, use a longer unique quote or
pass its zero-based UTF-16 `start` in the exact source text. Overlapping
matches count. The verifier sees the surrounding passage at that position.
Only the selected text can support the claim. In conversations only complete
utterances inside that range count, even if someone else repeated the same
words. On upgrade, a claim verified using a repeated passage awaits a fresh
check. An unused alternative or a link supplying context alone does not
trigger a check. Page text and revisions stay in place. The upgrade and
restore paths mark earlier verdicts with `-unique` only when all chosen
passages have a single match in the corresponding source version. This
preserves the original verifier identity and every other policy check.
A previous build that later writes a verdict with a selected quote cannot
issue this marker. The Brain checks that selection again.
A save whose cited references lack a current version is refused once, at
preflight, verification or commit, with one `revision_conflict` that separates
missing reads from stale explicit overrides, names up to 32 of them with a count
of the rest, and spells out the `knowledge_reference` batch calls that read them,
so a large page is not resubmitted once per unread reference.

New wiki publications and changed wiki prose also use the configured record check
before factual verification. The decision assesses the actual draft's synthesis
value, not its candidate pitch: a document inventory or copied boilerplate does
not qualify merely because it cites several sources. Concise integrated accounts
can qualify. Root orientation and unchanged-prose proof refreshes skip this
check. It uses the existing default threshold and off/shadow/enforce semantics;
unavailable or oversized context fails open and is auditable, not a quality
approval. Exact run-local assessments may be reused only for the same draft,
reference versions and policy. Final publication still checks current evidence
and library receipts atomically.

When an outcome proposes a non-null deadline, that same record-check request
includes an independent deadline-support dimension. Passing overall usefulness
cannot compensate for an unsupported action due date. The sources must establish
the date's role for the exact action and responsible actor, preserving approximate
windows and conditions. Related events, forecasts and monitoring times are not
interchangeable with an action deadline. A refusal identifies this facet and lets
the agent keep the useful outcome while clearing the unsupported deadline or
retrieving its support; review scheduling remains separate. Scores and the
limiting dimension are visible in the decision audit. Missing or malformed
answers retain existing unavailable behavior.

Person writes and explicit editorial retention reviews independently assess
`profile_distillation` in the same record-check request. The actual proposed
final profile must express distinct useful person-level meaning, rather than
copying a supporting-document inventory or repeating another retained fact.
Routine account rights and interface options do not alone establish useful person
context; consequential responsibilities, qualifications, permissions and constraints
remain eligible.
Necessary historical bounds and uncertainty remain; shorter prose must not
invent continuous history or erase distinct useful context. Corroboration stays
in evidence. The existing complete-profile receipt and atomic multi-fact
supersession protect reconciliation. Missing/truncated profile context or an
unavailable verdict is auditable under existing fail-open semantics; unchanged
ordinary proof refreshes still avoid a new value assessment.

When a wiki claim is unchanged, unverified and has no pending proof, an
unassigned verifier needs no copy of the original text. For direct support
from whole ordinary sources the gateway rechecks access, authority policy
and dependency revisions. The claim stays unverified and earns no credit
toward less frequent reviews. Changing the claim, assigning a verifier,
selecting a quotation or requiring attributed evidence still triggers a
full evidence read. An explicit source review also skips the full read for
the discovery decision it bypasses. Its bounded excerpt and any subsequent
evidence reads still obey the ordinary rules.

During a wiki review, a refused synthesis-value proposal need not cause repeated cosmetic rewrites.
After reviewing every offered claim against current evidence, the Brain may retain the exact
existing title and visible Markdown with `knowledge_save.curationDeferral` (reason code
`insufficient_useful_context`). This defers editorial improvement to the existing routine review
schedule without recording completed curation. It does not admit a new page, change prose, bypass
factual verification, or settle unreviewed claims. New evidence can still trigger normal maintenance. Supporting references may be replaced with a bounded set of current evidence references without changing claim IDs,
nesting, visible spans, qualifiers or support semantics. Such proof repair requires
current positive verification of every retained claim; verifier outages leave the
original page and pending work intact. Dependency changes still propagate normally.

The initial correction lane accepts assertion-only pages with supporting references;
pages containing disputed or unsupported claims, or non-supporting relations, remain
on the ordinary maintenance path. An existing offered wiki review can explicitly request `curationDeferral.factualRepair`
with up to eight existing claim IDs when a necessary factual correction or qualification
changes prose. Title, headings, claim identities and unrelated meaning remain fixed;
new pages, claim deletion and unrelated editorial additions are excluded. One versioned
repair-integrity decision replaces that proposal's synthesis-value assessment. Only an
enforced pass and current positive contextual proof for all retained assertions permit
the atomic write. The tools omit the correction option when the run lacks an enforcing
decision lane with document context. After checking the assertions and immediately before dispatching the write, the
gateway compares the decision with the live policy. A different mode, model,
threshold or missing policy blocks the write. The writer can keep unchanged claims pending or
perform a substantive ordinary review under the usual placement and proof checks.
The writer binds the approval to the exact proposal, model policy, run and dependency
versions. Editorial improvement remains deferred, not certified complete. Complete
before/after markup is limited to 24,000 characters per page for this bounded path.

Autonomous person-note retraction and supersession by an existing fact assess
`withdrawal_preservation` against the complete current profile and bounded
original sources. Retention and withdrawal share the same person-profile utility
standard: factual accuracy alone does not make generic boilerplate, routine transactions
or incidental episode associations worth preserving in the profile. Consequential
roles, relationships, constraints and historical meaning still require preservation.
A retention refusal alone never authorizes withdrawal. Outcome assessment receipts
use their own semantic policy version, so person-only utility changes do not
requeue otherwise current outcomes. Poor wording or a rejected rewrite is not evidence that its
useful meaning can be discarded. Useful context must survive in a retained fact
or an atomic revision/replacement; irrelevant, unsupported and redundant facts
can be removed. The writer rechecks the profile and source fingerprint after the
assessment. In `enforce`, a missing, incomplete or unavailable withdrawal
assessment leaves the old fact pending. This destructive-operation exception does
not change admission's fail-open behavior; `off` and `shadow` remain observational.

Root orientation saves must provide clickable navigation to each wiki they actually select as
supporting evidence. Claim references retain factual dependencies; Markdown links provide access
to the detail page. Context-only references and unrelated library pages do not require links.
This structural check does not establish the truth or relevance of a summary.
When a root has no wiki navigation, its frontier may include `recoverableNavigation`:
current readable page identities recovered from at most five meaningful history snapshots
within a 100-revision scan and 64 KiB text budget. Titles and revisions are current;
historical prose and proof are never offered. Candidate and compact-frontier limits can
make this investigation list incomplete. These hints grant no evidence or editing receipts,
do not restore links automatically, and do not alter root scheduling. The agent investigates
relevant current pages, selects useful navigation, or explains why none fits the orientation.

### Grounding interactive answers

The model can quote an original timestamp exactly as stored or with the
local time label it saw during the read. For a cited final answer the
transport recreates that label from the checked quotation in the session
time zone. A different time or zone cannot stand in for the checked text.
A rejected draft stays outside the conversation. The next request gets a
notice that the reply still needs to be delivered.

No second pass checks or rewrites what the agent says to someone talking to it:
conversations in the portal and apps, Deep Research replies, and Answer candidates
(the `/answer` API, MCP Answer and watch-firing answers) are all exactly what the
agent wrote. Answer candidates still pass the privacy reviewer, which decides what
may leave the machine, not whether the answer is true. The agent opens relevant pages and follows `knowledgeContext.answerPolicy`.
Only `verified_support` permits direct use of the exact returned statements,
with all their qualifications. This permission to cite a page does not
waive the independent search in owner chat. For other prose or a `source_checks` policy,
read the supporting records in `knowledgeContext.provenance`.

### Event time and historical questions

`validFrom` is inclusive and `validUntil` exclusive. Both use integer epoch
milliseconds. When both are known, the end must be strictly later. Omission
on edit preserves a bound, and `null` clears it. Leave an imprecise date in the
claim's wording. A source creation date alone cannot supply an event date.
Current answer reads filter expired and future claims before the 16-statement
support cap. The same time check follows supporting and enclosing claims.
A question, dispute or explicit contradiction blocks direct reliance on the
affected statement. Older statements can still appear in the readable page.

For a historical question, interactive `knowledge_fetch({id, asOf})` takes an
event instant in epoch milliseconds. It works on the current authorized
projection and requires source checks. For long pages it gives priority
to groups active at that instant, taking account of their enclosing time
bounds. Editing and `asOf` cannot be combined.
It cannot reconstruct what the system knew at the time or restore withdrawn
material. If the current page lacks evidence about that period, search the
permitted original sources.

`chronology.timeline` orders claims by their known bounds. It marks them
active, expired, future, undated or invalid. An undated statement cannot
establish an explicit historical state. Within each claim, `supportItems`
and `conflictItems` are zero-based indices into `provenance.items`, sorted by
source creation time. Check all required sources together for `all`, or a
sufficient alternative for `any`. Inspect conflicts before drawing a conclusion.
A reason flags unavailable, stale, contested or out-of-period support. The
32-pointer limit still applies. A truncated selection cannot establish absence.

### Loop navigation and tracking snapshots

Interactive loop search ranks open and snoozed loops only. Filtering before
the result limit keeps closed matches from crowding out active work. A direct
ID read can still open a completed or dismissed loop. It includes the latest
eight ledger entries in chronological order.

`list_loops` defaults to `mode: "navigation"`: summaries help choose records to open,
but supply no factual evidence or collection-completeness authority. Relevant `fetch_loop`
and source/wiki reads ground the answer.
An unrelated newly tracked record does not invalidate an answer about the records actually
opened; the original navigation rows still retain privacy/erasure checks.

For counts, empty inventories and recorded rankings, explicitly request `mode: "snapshot"`.
The engine captures observation time, accessible open/snoozed scope, stable importance/ID
ordering, requested limit, rows and truncation atomically. Answers carry visible historical
framing. Counts are exact only for an untruncated stored snapshot, never for real-world
obligations: source discovery and maintenance may still be incomplete. Original-member
access is checked when a snapshot receipt is validated; new collection members are not
silently substituted. Receipts are turn-bound and bounded.

### Complete source reads

Discovery accepts a complete source read assembled from exact `fetch_many` pages in the same run. Coverage is the union of validated character ranges at one source revision and privacy generation; gaps, repeated overlaps, malformed ranges and changed sources cannot establish a complete read. Receipts retain only bounded ranges, not copied source text. A successor run re-reads unresolved inputs.

Loop observation freshness diagnostics retain the public changed-evidence fallback while
reporting a closed internal refusal category (receipt binding, owner availability/privacy,
source generation, association, proof, or bounded validation failure). Diagnostic
comparison hashes are turn-local; loop record identifiers and hashes are not logged.
These diagnostics do not relax the original observation or source-authority fences.

Source frontiers present at most eight sources at a time, within the configured
frontier limit. Long originals also share an estimated reading allowance per
offer. The allowance is 32 times the smaller of `brain.documentReadChars` and
8,192, measured in stored UTF-8 bytes. At the default this is 256 KiB. This
conservative estimate leaves room for shorter replies and follow-up work.
The first eligible original can exceed it. Once another original would cross
it, later sources wait in order for a new offer. Only presented excerpts
charge the size of their originals. Records settled by the decision gate
cost no reading allowance. The batch, its joint review and the run's tool
limit stay the same. An exceptionally long original can still exceed a run.

Run-local
`sourceRead` feedback distinguishes complete, partial, required and unavailable
reads. If a run tries to finish discovery too early, the refusal gives the
first unread UTF-16 offset for `fetch_many`. A group refusal identifies
incomplete reads by position in the submitted group. The agent can continue
without requesting the frontier again. A replacement, exclusion or erasure
invalidates the old position. A delayed acknowledgement of an old version
cannot overwrite newer progress or the current offer. After different
offers, the agent must still name the exact fingerprint. Only complete reads at the current source and
privacy generation authorize discovery coverage.
Deferred reference results never count as reads.

Background sessions stop inference when the first tool-call-budget refusal arrives,
and maintenance sessions also when their context budget is reached.
Completed writes and observed usage remain recorded; the existing durable-progress continuation
policy decides whether a new bounded segment may resume unfinished maintenance. A cap
never increases the tool budget or replays the completed segment's writes automatically.
Cumulative live usage is used when cap cancellation suppresses a provider terminal;
unreported provider spend cannot be reconstructed. Interactive sessions keep their
separate completion behavior.

### Complete page reads during maintenance

Citation receipts record exact byte versions of source documents, partial
page reads and citations. A complete current wiki or root read also binds its
canonical meaning, qualified claim proofs and dependency state. That authority can
survive a projection refresh that changes only revision banners or maintenance
counters. Changes to factual text, support, proof policy, source freshness or
readability still refuse release. This does not make unverified page prose evidence.
Support references are semantically unordered; reordering the same reference set
does not advance a claim's meaning revision.

### Noticing and follow-up searches

Noticing looks for a useful connection or change across the recent window.
It samples up to 12 records from each quarter of the window and another 12
from the preceding window. The planner removes duplicate bodies and skips
excluded or generated material. It also checks both the sampled records and
prior conversation hints against individual removals, including the source
stream. A matching identifier in another stream stays eligible. It uses the
same metadata and title size limits
as automatic original lookups. Shared distinctive title terms suggest
cross-source comparisons or a change over time. If both titles contain
recognized reference numbers, at least one must match. The run receives document IDs
and a reason to compare, change or revisit, with up to three distinct leads.
It can also explore outside the shortlist on an ordinary pass.

When two titles have the same terms, the planner can compare changed times,
amounts or decisions in up to 16 openings of 1,024 characters from documents
no larger than 8 KiB. A new date alone does not qualify. It offers at most
one such pair. A comparison is a suggestion to investigate. Neither the
text of the openings nor a conclusion about them enters the prompt.

After a clean pass delivers both complete originals, a process-local cache
of up to 128 fingerprints keeps that pair out of the shortlist for 48 hours.
A changed version, matching feedback, retrieval event or Tasks setting can
reopen it sooner. Pages of one version count together when delivery covers
the entire text. Missing pages, dropped results, unsuccessful tool calls
and suggestions the agent ignored earn no suppression. Restarting clears
the cache.
This does not affect discovery, owner searches or eligibility for other work.

All observation producers check the originals again when saving, including
unquoted citations. The morning selection checks source identity even if no
verifier is assigned. A Brain-generated record or an agent conversation
cannot corroborate an observation. An ordinary conversation is eligible.
A quote must resolve to one original passage after the usual normalization.
Supply a longer excerpt if the same words occur more than once.

When a verifier is available the morning check supplies each quotation
with its own local context. Each quoted premise must contribute a separate
witness, even if two passages come from one document. The text around a
quote can qualify its meaning. It cannot provide a missing witness.
For a citation without quotes the check retains the source or its bounded
head and tail. An unavailable verdict leaves the claims unchecked.

A citation in an observation remembers the source generation at the time
of writing. If the document changes, Noticing can reconsider the pair
even if the original quote still appears or the observation already went
out. Older links have no generation. For those, a known source correction
recorded after the observation releases the pair. A pending removal review,
a stale knowledge node or a stale closure also stops that observation
from blocking a new comparison. The planner and its duplicate check use
the same rule. Another current observation can still cover the subject.
The morning check and the owner's explicit feedback are independent.

With interest enabled, recent explicit feedback can promote or suppress
similar subjects. If any source is excluded the planner skips the aggregate
interest and reaction samples. With interest enabled and Omnesis chat in scope, a completed
owner turn whose searches (including `knowledge_recall`) all returned no results can suggest revisiting that
topic after a matching document arrives. A failed attempt to open or cite a
previously returned record can also signal a gap (`proof_gap`). A successful
citation, parallel success or later recovery suppresses this signal. Guessed
document IDs alone never count. For protected citations, the host keeps
a flag for each batch position that targeted an earlier hit. This keeps
rejected quotations and guessed IDs out of the stored tool arguments.
The evidence projection can record retrieval outcomes (`empty`, `mixed`,
`found` or `proof_gap`) for the last four consecutive completed owner turns.
Each refers to an existing utterance and its original completion time. A turn
without tools occupies a slot without creating an outcome. With Brain enabled,
the gateway binds those boundaries to the exact saved transcript. Extending
the window requires the old transcript to match the new prefix exactly. Opening
the thread on another device or saving a queue cannot change who asked or
when. Integrations, restored or edited histories and older transcripts without
this receipt contribute no hint. Large histories above 1,024 messages or
2,097,152 serialized characters also skip this optional check. Topic matching
uses the owner's words locally. Search text, tool arguments and assistant prose
are absent from the lead list. An empty search creates no interest vote and
says nothing about whether the agent answered the question. The same two-day
cooldown applies to a single arrival as to a pair after a complete successful
read. A new miss or a new arrival can bring the topic back immediately.

A short status under an empty or generic title can use one remaining lead.
This needs a distinctive reference in the unanswered request and one clear
change for it in the sampled openings. A matching arrival with a useful
title takes priority. The fallback skips repeated references, ambiguous
wording and partial bodies. It requires a complete message of at most
1,024 characters. It shares the 16 opening reads with ordinary comparisons
and skips bodies above 8,192 bytes. If the sample exceeds the remaining
read budget it offers nothing. The proposed ID still needs a fresh read.
This checks uniqueness within the sample only.

When the remaining daily allowance falls below a typical recent pass or only
one run remains after earlier spend, the scheduler can leave room for repairs.
Two consecutive failed passes add a cadence of backoff. A compact pass limits
the shortlist to one after repeated errors, a dispute, more negative than
positive reactions or low headroom. With Tasks disabled the planner ignores
task-linked feedback. A compact pass offers only search, fetch, observation
listing and a note. Two search calls can each issue two queries with up to
five hits apiece. Four fetch calls can each request three originals in pages
of up to 8,192 characters. Listing and proposing a note each have two calls.
Exhausting search leaves fetches available to finish a read.
Noticing can add at most one observation per run, including retries. It must
read each original document completely at its current revision and quote
each citation. The writer rechecks the source IDs and revisions in the
transaction that records the observation. Noticing cannot cite agent
conversations, supersede or withdraw observations, edit a profile or create
a task. A pass may end without a write.

### Reviewing overlapping time entries

A collision sweep shares capacity between related loops and overlapping
time entries. It reserves a place for a time pair when both queues are busy.
With one slot, priority alternates by cadence period. The job binds both
annotation revisions and rechecks the interval and source visibility before
showing the pair. Restricted evidence defers review only through the last
millisecond shared by both entries. A vanished, changed or expired pair can
settle without inference. Editing either entry permits a fresh check.

If the gateway stopped during the final allowed attempt, a later sweep can
replace that attempt while the overlap is still relevant. The claim must
predate this session and be at least an hour old. The writer checks the same
pending run again and records its failure and replacement together.

An overlap by itself says nothing about whether the owner has a conflict.
The agent checks both entries at the presented revisions and reads their
supporting originals to completion. With Tasks available it searches related
work. Before noting an overlap it checks for duplicates, starting with the
exact pair and paging through related observations. The next cursor becomes
usable only after that page reaches the model. An unrelated backlog cannot
crowd out the check.

A new observation needs evidence from both sides, including originals reached
through a task or calendar projection. The writer rechecks the revisions,
intervals and support in the save transaction. The observation expires with
the overlap, and a change to either entry can invalidate it sooner.

A versioned pair needs a final `time-overlap <first-id> <second-id> <outcome>`
line after the final tool, with `actionable`, `unrelated`, `duplicate`, `stale`
or `uncertain`. With Tasks off or excluded, a review can record only the
verdict. Otherwise an actionable verdict or an attempted note needs a saved
observation for this pair. Corrected reads and writes count in the same
attempt. An incomplete review retries with backoff. An exhausted attempt
budget leaves the failure visible until a revision changes.

For automatic decay checks on eligible loops, the engine compares each
pending schedule against its last update, check count, importance, deadline
day and scheduling settings. An unrelated loop change leaves the due time
and retry count intact. A review can change its own schedule. If a sweep
arrives while that review is running, it leaves the current attempt intact
and checks again after settlement. The completed review keeps its history
and token usage. The next appointment gets a separate run. A scheduling
policy change invalidates the previous completion marker before the first
replacement. After an interruption the next sweep checks the schedule even
if the old settings have been restored. A crash on the final allowed attempt
can leave a check that the queue cannot claim again. Once it is at least an
hour old and predates this session, the sweep can fail that attempt and
schedule one replacement in the same transaction. An active attempt is
protected regardless of duration. User tasks remain exempt.

### Empty morning briefs

The morning run's preflight rechecks the open observations, then reads the same
temporal horizon, ranked observations and loops coming due that composition uses. An
entirely empty packet settles without a model turn or a message: missing bootstrap
evidence is not an all-clear finding. An unavailable horizon defers without
inference. A day already sent settles at once, and a run that has inputs but ends
without calling `morning_brief_send` fails and retries.

The composer sees approaching deadlines in day order, then overdue work,
then other recent context. Due items are counted before the prompt limit.
The calendar distinguishes items omitted for space from unread result pages.
A partial calendar gives no assurance that a time is free. Preflight and
composition share a calendar snapshot for the attempt. Deleting evidence or
removing a source invalidates the snapshot. If visibility changes during
a read, the run defers or fails without exposing that snapshot. Before sending, the
gateway repeats the bounded read for that same interval. A changed snapshot,
a change in source scope or a failed check blocks that send.

The owner's tasks come first within a deadline day and among overdue items.
A pending suggestion can prompt a brief. Ignored, withheld, stale and
unverified suggestions awaiting evidence review cannot. The owner can keep a
task after the original that prompted it goes away. Excluding the task
source hides task context and task-linked observations from background review.

The morning recheck stops if access changes. A corrected original can
invalidate an observation even when the quoted words survive. During
composition the gateway tracks the ranking, displayed task changes,
calendar originals and versions of additional references the composer read.
It checks them again before publishing the message and before notifying
devices. A stale draft waits for a fresh attempt.

The conversation and observation ledger live in separate stores. Before a
new append the writer records its message ID, ranked IDs, omissions and
reference IDs. After a crash the gateway checks for that exact message
before applying the original selection. A replacement ranking cannot ship
or suppress observations under a previous draft. An unpublished message
has no such effects. Pending records contain no brief text and retain up
to seven daily selections. Recovery reads a shared transcript once per pass.
An active session can defer an edit. Pending owner text left by a restart
stays available for review across a change of day. Calendar projections
are compared after staging the file. Push must be enabled both when
submitting and when notifying.

The standing conversation lists the most recent 60 brief references. When
a reference leaves that list, the stored assistant message retains its day
and message ID privately, including through an ordinary history restore.
The original send time continues to date replies when present.
This marker stays out of replies, search text and model prompts. Old files
that already lost a reference cannot recover it from wording or position.
A seeded library starts without pending deliveries.

A periodic check replaces a brief with a notice if an observation in its
ranking has been erased outright. Even a reported omission can appear in
the prose. This check also covers an interrupted delivery if it can verify
and edit the exact message. The gateway waits for earlier indexing work and
verifies any searchable copy before clearing the retry record. A busy thread
or failed update waits for the next check. Ordinary
retention leaves an outcome and does not trigger removal. Deleting a source
removes its link and keeps the observation for review.

### Resuming joint organization

A joint organization run can resume after all source repairs have settled: its
explicit organization outcome is still actionable work. Empty frontiers that are
waiting for inputs remain unpaid; restarting does not discard the pending outcome.

### Source progress and existing outcomes

Source interpretation also reconciles progress into existing outcomes when no new
request or page is warranted. It reads plausible matching loops and relevant later
evidence before resurfacing an older request. Partial progress preserves the
outcome's independently outstanding scope; it does not imply full completion.

### Candidate curation obligations

Proposed wiki candidates retain a durable curation obligation. An unresolved candidate
becomes eligible after the configured soon delay; this does not authorize publication
or bypass source readiness, privacy, budget, or value checks. Admission binds the
obligation to the actual source work and survives a restart or deferred batch retry.
After those sources settle, the frontier offers remaining candidate decisions. The
agent must publish/merge, explicitly defer/dismiss, or retain the proposal with a
future reconsideration time. A failed draft or cohort no-page decision does not by
itself resolve a candidate's scope. Explicit reconsideration times take precedence;
ordinary deferred review keeps the long review cadence. Existing proposed candidates
receive conservative review debt without claiming they were never assessed.

Pending candidate generations also coordinate their admitted source work. Shared
candidate obligations join maintenance groups without adding factual graph edges.
The writer reserves this affinity atomically; older separately admitted batches
use one deterministic owner, so waiting siblings do not buy a model turn. Seed
limits still split large groups into bounded chunks. A source-settled chunk can
finish while siblings remain; the last eligible chunk retains the explicit
candidate decision. Retry bindings preserve progress. If a source revision was
parked and new evidence warrants a fresh admission, the candidate starts a new
decision generation once the previous one has no live work. The old parked work
cannot block the new decision. Deciding a candidate never completes independent
source obligations. This prevents new overlapping
admissions; it does not undo work already paid before an affinity was discovered.

Knowledge claim verification unavailability retains the claim unverified. Operational logs
expose only a closed failure category
(timeout, cancellation, explicit HTTP rate limit, protocol failure or unknown), with a closed
protocol subcategory where available. Provider error text and response bodies are excluded.
Adapters that flatten provider errors remain unknown; these diagnostics do not establish why a
historical attempt failed or change verification, retry limits or backoff.

### Conversation evidence authority

The gateway keeps its own conversation history searchable, but a prior assistant
answer is not an independent source of world facts. A source-owned projection
binds actual user/assistant utterance ranges to the persisted transcript body;
rendered speaker labels, generated seed prompts and tool results cannot establish
those roles. Wiki claim verification consumes complete,
attributed speech statements rather than the raw dialogue as factual evidence.
User reports remain user testimony; questions are not affirmative facts. Assistant
utterances support historical statements about what the assistant said, not
independent confirmation of the embedded claim. Citation links remain navigation:
current original evidence must be read separately.

The current bounded projection offers at most 16 fully observed utterances of at
most 1,600 UTF-16 code units each, provided the complete escaped attributed
statement also fits the 2,048-character witness limit. Longer utterances and
partially read utterances are withheld rather than clipped. They remain readable
and searchable, but cannot provide a factual witness through this path. Missing,
stale or legacy role projections provide no authority until normal conversation
reprojection. Role/policy changes advance semantic source revisions, including
same-body changes; evidence privacy and source-currentness checks still apply.

New document-annotation and evidence-backed temporal-entry proposals run their existing value admission after cheap evidence and privacy checks and before entailment verification. An enforced low-value refusal therefore avoids the verifier call. Caller cancellation stops subsequent checks and writes; it is not permission to save an unverified annotation. Temporal evidence is checked again after value admission and verification; a changed or hidden source requires a fresh read. The writer checks the quoted source revision again inside the transaction.

A document-derived timeline entry needs a current quotation when an edit
changes its sentence, classification, date, precision or inclusive end. The
optional verifier receives the complete resulting statement and interval,
even on a date-only edit. With no verifier or no verdict the exact quotation
check still applies, but a quotation alone cannot establish semantic support.
Changing links alone can preserve a live quotation. An entry with no source
links and no evidence can still be moved as the agent's own scheduling note.
The writer rejects a changed entry revision even when timestamps are equal.
On conflict, reread the entry and source before proposing a replacement.
Link-only edits advance the revision but leave the fact's edit time in
place so a queued source change still checks the quote. Replaying only
unchanged facts without new evidence does neither. Source-specific
attribution checks run before either model. Calendar rollover and
reversed ranges are rejected. Instants reach the verifier in UTC.

A readable wiki or root can be stale as a whole while retaining individually
current claims. Its qualified support contains only asserted claims whose
current contextual proof, supporting dependencies and enclosing claims pass the
same bounded reference checks. The page remains labelled stale; omitted prose
and navigation are not evidence. Support coverage reports budget truncation,
and never promises an exhaustive inventory. Main-agent use still requires the
actual full page read and an unchanged authorized snapshot; root injection uses
the same qualified support checks within its character budget. An erased or
retired page is unavailable as a whole. Direct reads can materialize a freshness-only
mirror lag without writing: the stored body, title, hash, metadata and creation
time must exactly match the canonical builder at its recorded validity and the
same physical revision. The emitted effective projection supplies the exact bytes
used by pagination, citation checks and answer snapshots. Older revisions,
corrupt mirrors and unavailable ancestors still refuse the entire read. Search
and index exposure remain strict; this fallback does not refresh search results.

Codex pool diagnostics separate admission wait from leased runtime duration.
Contended requests emit content-free `Codex pool timing` lines at info level;
uncontended requests use debug. The component names the pool lane and an
engine-generated opaque request ID joins lease and completion records. Granted
leases include the pool member index to correlate its runtime logger; this is
not a caller/session identity.
`waitMs` measures monotonic time until a member is leased; `leaseMs` measures
time from that lease until iterator settlement, including authentication preparation, transport
and consumer backpressure, so they are not model-compute measurements. A waiter
cancelled or disposed before admission reports `granted=false`. These diagnostics
do not change priority or capacity, and an inference lane alone does not identify
whether a judgement serves foreground or background work.

Loop claim proofs include the bounded final outcome text, title and selected span
as interpretation constraints. Surrounding claims do not become evidence for the
selected assertion. A split claim therefore retains its temporal and conditional
context; source support and privacy/version checks still apply independently.
Literal-only loop proofs are not qualified support. Existing bounded policy
reviews gradually revalidate retained owners, including completed outcomes,
without reopening them. Context over 16,384 characters is refused, not truncated.
This does not add verification to every operational loop update or guarantee that
an existing description is true; the operational value gate and terminal claim
proof remain separate checks.

Exact loop reads expose current context-verified assertions as qualified support,
including their modality, attribution and time bounds. Enclosing outcome prose
is returned separately as interpretation constraints, never additional proof.
Unverified siblings, tracked open state and priority do not establish present-world
obligations or completion.

Completed maintenance batches can settle their remaining run receipts alongside active
region-fenced work without starting a model or adopting new source changes. This terminal
housekeeping does not remove the exclusive admission barrier for live root or aggregate work.

Whole synthesis references explicitly report orientation-only use; a successful read
or version receipt does not qualify their prose as factual support. Accepted synthesis
saves return up to 64 stored claim verification states for that revision, with an explicit
truncation flag. A concurrent revision or privacy change makes the summary unavailable.
These states are diagnostic, not fresh support receipts: accepted storage and completed
review work can still leave claims unverified. No automatic retry or stricter completion
gate is implied; reuse exact qualified claim references or original evidence.

Root prompt support is checked against the exact qualified assertions originally exposed, including their selected proof and source identities. Navigation, unrelated sibling prose, physical revision banners and later context-budget fitting do not themselves invalidate those assertions. Changed selected context, proof or source authority, including deletion of a selected claim's source, still withholds the captured support; re-verifying unchanged words against changed evidence does not substitute a new proof into an existing answer. These private checks add no evidence to the prompt.

The verifier service admits at most two independent remote checks (Codex, HTTP or Anthropic), while native model contexts remain serial. This internal safety ceiling does not enlarge a backend's shared inference pool. Configuration swaps and disposal wait for every admitted operation's underlying cleanup, including canceled calls; caller deadlines and unavailable-write behavior remain unchanged.
