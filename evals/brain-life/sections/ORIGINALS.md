# Choosing the right sources inside a page

Suppose the agent already knows which page to read. It has the user's
question but no claim ID. Can wording from the life overview help it
find the relevant original on that page? This is a retrieval experiment.
It does not grade the choice of page, answer quality or authorization
to use a statement as an answer.

The [information scent essay](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory)
suggests giving an agent better clues for the next step.
[MatRAG](https://arxiv.org/abs/2610.01767) discusses retrieval at more
than one resolution. [AdaTutoRank](https://arxiv.org/abs/2609.32472)
motivates checking whether the retrieved set covers everything needed.
The procedures here do not reproduce either model.

## Protocol

Use the ordinary owner page reader with a question. Compare the ordered
original pointers that reach the reader with a second pass that also
uses the wording of the overview observations pointing at each claim.
Accept only current checked observations pointing to a single claim.
The alternate wording is a clue for finding an original, never evidence
for a statement. Do not increase the response limits or remove earlier
matches to accommodate additional ones. Keep the exact-link route and
date and reference handling separate. Measure in a disposable library
with scripted verification. Check the costs of reading the extra text.

Use Seasons during development. Before looking at the new questions,
freeze the scoring rule and candidate. The independent Almanac set has
three snapshots, two pages per snapshot and twenty distinct originals
per page. Six overview observations point into each page. Per page,
twenty questions each require one original, four need two, and two ask
for a plausible missing detail. There are 144 answerable questions and
12 controls. The question author sees only the originals. The reader
receives a page ID and the question. It sees neither answers nor source
keys. The scorer checks exact excerpts in both records of every join.

The main measure is complete original coverage in the first three
distinct pointers of the serialized response. Report first place,
coverage anywhere, extra pointers, missing-detail controls and bytes
separately. The two-record cases need both. Require at least six more
complete sets in the first three on Almanac, no more than one lost
first-three success, no lost full-response successes, no additional
pointer on a missing-detail question and at most 5% more bytes overall.
Require no net loss on Seasons. Count a result with no pointers as a
miss for any answerable question. A pointer on a missing-detail control
measures distraction, not necessarily a false answer.

## Tests and result

The alternative looks for up to 16 single-target links into the
requested page on the current life overview. It uses only independently
checked observations without attribution. Ignore dates, reference codes
and nested selections in this comparison. Take the existing term weight
log(1 + claim count / frequency), with a minimum frequency of one. Add
one quarter for an overview term already matched in the claim and
three quarters for an overview match absent from the claim. Reorder
only the selected claims. Keep the same evidence requirements.

| Set and method    | First useful | All in first three | All anywhere | Other pointers |     Bytes |
| ----------------- | -----------: | -----------------: | -----------: | -------------: | --------: |
| Seasons, ordinary |          118 |                131 |          139 |            583 | 1,740,098 |
| Seasons, overview |          121 |                131 |          139 |            583 | 1,740,098 |
| Almanac, ordinary |          101 |                109 |          118 |            468 | 1,742,181 |
| Almanac, overview |          103 |                112 |          118 |            468 | 1,742,181 |

The denominators for success are 140 and 144. First useful means
at least one of the required documents came first. Other pointers and
bytes include the 20 and 12 questions with no answer. These received
105 and 39 pointers respectively with either method. Each method
returned 159 of 160 individual required documents across the Seasons
questions and 141 of 168 across Almanac. Ranking cannot recover an
original that never made the response.

On Almanac all four gains came on questions linked to the overview.
One two-source question lost its second source in the first three.
The result fell short of the six-question threshold. On Seasons one
question gained and another lost. Keep the alternative out of the
product. Single-pass median local tool times in milliseconds were
4.67 and 6.66 for Seasons and 11.94 and 10.28 for Almanac. These
are observations under changing load and say little about latency.

### Reproduce

In an isolated development checkout start with the unmodified page
reader. The two question sets include English, Spanish and French.
They use fictional current records. This is a test of relevance after
access checks, with no adversarial conflict between sources.

```sh
p=evals/brain-life/sections
out="$(mktemp -d)"
git apply --unidiff-zero "$p/baseline.patch"
for bank in seasons almanac; do
  node --import tsx "$p/originals.mts" "$bank" > "$out/$bank.before"
done
git apply --unidiff-zero "$p/wording.patch"
for bank in seasons almanac; do
  node --import tsx "$p/originals.mts" "$bank" > "$out/$bank.after"
done
git apply --reverse --unidiff-zero "$p/wording.patch"
git apply --reverse --unidiff-zero "$p/baseline.patch"
```

Match rows by question ID. Sum `first`, `topThree`, `complete`, `other`
and `bytes`. Filter for `kind === "missing"` to count distractions
separately. Entries in `docs` are distinct in order of arrival. A
record occurring twice cannot displace another record or earn double
credit. The input builder checks all source links in groups of eight
outside the measured read. These setup checks never extend the owner's
read budget.

## Choosing several sources together

A user can remember a phrase the summary dropped. The first attempt
ranked individual records using their own wording. It brought Almanac
from 109 to 120 complete sets in three, winning 14 but losing three.
A better average can hide a lost qualification.

[GeoRAG](https://arxiv.org/abs/2606.29328),
[Shifting from Ranking to Set Selection](https://arxiv.org/abs/2507.06838)
and [Compare Before You Pack](https://arxiv.org/abs/2611.40954)
motivate treating the next three sources as a set. Here is the local
rule, applied to at most eight claims.

1. Use the words in the question and each claim, the source title
   and matches in a short original already opened by the ordinary
   proof check. Consider bodies only when title plus body is at most
   512 characters. Discard matches in a body with caption visibility
   changes. Require current independent observations without event
   bounds, attribution or conflicting pointers. Each must have one
   distinct original. Skip codes, explicit claim links and historical
   questions.
2. Allow one extra pointer if there is room and at least two matched
   words from that source occur in no other entry on the page.
   Require the ordinary proof for that original. Give it no new
   verification or read credit in the focused result.
3. Preserve every term covered by the first three and maximize the
   number of new terms. At most 56 triples compete. Keep input order
   on a tie. Order the winning three by summed log rarity with a
   multiplier of 1.2 when both summary and original match the term.

We used Seasons and Almanac to develop this rule. Before examining
Winter we required five net new complete sets in three, at most one
lost, no lost whole-response successes, at most two new control
pointers and at most 5% more bytes. Winter adds four English and
German pages, each with twenty originals. A separate author received
the original records without their summaries to write the questions.

| Unlimited delivery | First | All in three | All anywhere | Both in three | Control pointers |
| ------------------ | ----: | -----------: | -----------: | ------------: | ---------------: |
| Seasons, previous  |   118 |      131/140 |          139 |         15/20 |              105 |
| Seasons, together  |   136 |      139/140 |          140 |         19/20 |              105 |
| Almanac, previous  |   101 |      109/144 |          118 |         13/24 |               39 |
| Almanac, together  |   123 |      122/144 |          125 |         14/24 |               40 |
| Winter, previous   |    78 |        75/96 |           80 |          6/16 |               16 |
| Winter, together   |    81 |        81/96 |           84 |          7/16 |               16 |

First means any necessary record in first place. The three new
orderings lost no previously complete set. On Winter the serialized
size grew by about 0.3%. The retrieval measure is deliberately separate
from whether any statement can actually answer a question.

## What survives a real tool limit?

[Less can be More](https://arxiv.org/abs/2608.25115) motivates
rechecking at a fixed budget. [Relevance Is Not Sufficient
Evidence](https://arxiv.org/abs/2609.37469) motivates measuring intact
support separately from a link. We ran the same questions with the
[Codex result fitter](../../../packages/agent/src/codex-app-server-reads.ts)
at 12,000 characters, including local-time labels in Europe/Paris.
Bytes in the tables are UTF-8. A cut can leave readable text but
earns no full document receipt. We count no usable links or proofs
in that case. A delivered proof means a qualified statement about
each required document survived. It need not contain the exact answer.
The scorer checks the read ledger before and after acknowledgement
of the actual output.

When an ordinary result would be cut, the reader can give up the
extra pointer, remove a duplicate timeline on undated observations
or share identical qualifications. Keep the full body, each verdict,
support logic, source timestamps, reference and both revisions. The
verified statements with scope must expand to the exact original
strings. An omitted excerpt is recoverable by claim ID. A lead with
no verification keeps its own excerpt. If the whole proof does not
fit, send complete groups in order with source checks required. A
long optional link must not block a smaller ordinary set.

[ONTO](https://arxiv.org/abs/2604.17512) and
[Dynamic Tool Output Compression](https://arxiv.org/abs/2609.26121)
suggest exploiting repeated structure under pressure.
[Right Values, Wrong Places](https://arxiv.org/abs/2608.25358)
motivates keeping identity explicit. We avoided joining fields by
position. An earlier variant omitted repeated update times and
versions. We retained those distinctions in the light of the
[time comparison](REPEAT.md).

### Decisions made during development

On 420 questions from the first three collections, 380 had an answer.
We required at least 60 additional complete sets in three from
adaptive delivery, no lost first-three success, no lost whole response
and zero new authority from cut results. The qualification-sharing step
had to recover at least 40 more complete proofs with no lost proof
and no more than 10% additional bytes. We measured the steps separately.

| Reader                         | All in three | All anywhere | Complete proof |
| ------------------------------ | -----------: | -----------: | -------------: |
| Previous, cut at delivery      |          190 |          196 |            196 |
| New order, cut at delivery     |          201 |          204 |            196 |
| Fit whole groups first         |          341 |          348 |            201 |
| Share statement qualifications |          341 |          348 |            295 |
| Share common claim fields too  |          341 |          348 |            305 |
| Reuse exact text by ID         |          341 |          348 |            316 |

We tried reading up to eight more original records beyond the ordinary
sixteen. Almanac lost three complete first-three sets without a gain.
We also tried softening the extra-link rule. Two terms on up to two
records each yielded five more complete first-three sets on these
questions. The first design lost two proofs. Retrying the ordinary
selection during fitting and removing repeated excerpts corrected that.

Solstice was still unseen at the decision point. Its four English and
Spanish pages have 24 original records each. An independent writer
received only the originals for 96 single-record questions, 24 joins
and eight controls. We required at least three new complete sets in
three from the looser rule, with no losses in complete sets or proofs
and under 3% byte growth. The looser rule added **zero**, plus one
irrelevant pointer. We rejected it. The compact representation alone
preserved all 99 first-three successes and raised complete proof
coverage from 72 to 75 with fewer bytes. We kept that change.

### Final paired replay

| Bank and method |    Cuts | All in three | All anywhere |   Proof | Both in three | Control pointers |
| --------------- | ------: | -----------: | -----------: | ------: | ------------: | ---------------: |
| Seasons before  |      73 |           73 |           76 |      76 |             6 |               45 |
| Seasons after   |       0 |          139 |          140 |     139 |            19 |              105 |
| Almanac before  |      59 |           68 |           68 |      68 |             4 |               18 |
| Almanac after   |       0 |          121 |          124 |     108 |            14 |               40 |
| Winter before   |      32 |           49 |           52 |      52 |             5 |                4 |
| Winter after    |       0 |           81 |           84 |      69 |             7 |               16 |
| Solstice before |      49 |           55 |           57 |      57 |             8 |               11 |
| Solstice after  |       0 |           99 |          105 |      75 |            12 |               27 |
| Previous        | 213/548 |      245/500 |      253/500 | 253/500 |         23/84 |               78 |
| Current         |   0/548 |      440/500 |      453/500 | 391/500 |         52/84 |              188 |

No complete first-three set, whole-response success or target proof
was lost. The total fell from 5,551,718 to 5,217,126 bytes with the
mirror clock fixed at each chapter. Unnecessary links **rose** from
564 to 1,729 across all questions. On 48 absent-detail questions many
more plausible but insufficient links survived. The pooled local p95 rose
from 8.9 to 10.5 ms in one pass under variable load. We measured neither network delay nor typical incidence
of cuts here.

Run from a disposable checkout with the normal reader. Compare each
bank by ID. Omit `--capped` from both calls for the unlimited pass.
The synthetic gateway assigns fresh mirror IDs each time. Both sides
of a manual model pair use the same page ID. Whole-file digests of
the delivered text can vary between runs.

```sh
p=evals/brain-life/sections
out="$(mktemp -d)"
for bank in seasons almanac winter solstice; do
  node --import tsx "$p/originals.mts" "$bank" --capped > "$out/$bank.after"
done
git apply --unidiff-zero "$p/baseline.patch"
for bank in seasons almanac winter solstice; do
  node --import tsx "$p/originals.mts" "$bank" --capped > "$out/$bank.before"
done
git apply --reverse --unidiff-zero "$p/baseline.patch"
```

## Could the model use it?

[Lost in the Middle](https://arxiv.org/abs/2307.03172) and
[Notation Matters](https://arxiv.org/abs/2605.29676) motivate checking
the model on the delivered representation. We chose a stress sample
by opaque question ID before scoring. For each of the first three
collections we took four overview questions, five details, one
two-record question and two absent details that hit the ordinary
delivery limit. This is 30 answerable questions and six controls.

Both arms use the same order and transport. Only one can fit its result
before delivery. Alternate which arm goes first. A fresh model sees the
question and delivered page, including any readable cut prefix. It may
choose up to three original records in one batch. A second invocation
sees just the question and any delivered originals. It can answer with
exact quotes or decline. Neither sees reference answers, selected IDs
from the scorer or previous replies. This controlled task is different
from unrestricted owner chat. It measures neither ordinary frequency
of cuts nor end-to-end latency.

We required eight additional mechanically grounded answers, at most
two losses, no new invented answer to the controls and a positive
difference after blind review. Grounded here requires exactly the
needed documents, with one real quote each. The independent review
checks whether the answer is actually right and whether those quotes
cover its details. Strict requires all three checks. We randomized
the reply IDs, removed the arm and order, combined identical inputs
and gave a separate model reviewer the question, reference, original
texts and reply. The reviewer judged 61 distinct inputs in the first
pass and 62 in the second. Re-expand duplicates before comparing.
This is model grading and may contain errors.

| Trial, 30 answerable | Complete original batch | Grounded | Right | Right with sufficient quotes | Strict |
| -------------------- | ----------------------: | -------: | ----: | ---------------------------: | -----: |
| First, ordinary      |                      15 |       14 |    15 |                           15 |     14 |
| First, prototype     |                      29 |       29 |    29 |                           25 |     25 |
| Repeat, ordinary     |                      15 |       14 |    15 |                           15 |     14 |
| Repeat, current      |                      28 |       27 |    28 |                           24 |     24 |

The first prototype omitted repeated update times and current versions.
The repeat used explicit versions and dates, shared fields and the exact
text by ID. It also set the projection's local update time to the
chapter clock. The 36 question IDs and paired order stayed the same.
This is a repeat on known questions. It cannot isolate differences
between the two compact formats. Both passes used `gpt-6-luna`.
All 144 assigned replies were scored. Later edge repairs for a lone
word and a long title preserved the measured coverage and byte totals.

On the repeat, 14 questions gained a grounded answer and one lost one.
Eleven gained a strict answer and one lost one. Four right answers
lacked a fully supporting quotation. One question asked about a
mistaken signal. Both readers selected a description of the planned
signal. Neither pass invented a missing detail on the six controls,
but the compact reader opened eight unnecessary originals on those
six questions alone in the repeat. A real quotation is a weak check
on its own.

| Trial, 36 questions | Calls | Page bytes | Extra original reads | Invalid or duplicate choices | Uncached input | Cached input | Output |
| ------------------- | ----: | ---------: | -------------------: | ---------------------------: | -------------: | -----------: | -----: |
| First, ordinary     |    56 |    425,030 |                    7 |                            4 |        453,219 |      297,472 |  2,110 |
| First, prototype    |    70 |    379,042 |                    8 |                            2 |        495,101 |      404,736 |  3,453 |
| Repeat, ordinary    |    56 |    425,030 |                    7 |                            6 |        398,152 |      352,512 |  2,148 |
| Repeat, current     |    71 |    363,257 |                   11 |                            1 |        455,692 |      458,240 |  3,454 |

Successful selections often triggered an answer call the ordinary arm
skipped. Smaller page responses did **not** mean less total inference.
No cost saving is inferred from prompt lengths or cache behavior.

For the paired check, run outside tests and CI. The dry path uses a
scripted response. The live path makes paid model requests. Supply an
absolute path to a local executable that checks usage before each
request and exits zero only while that request is affordable. Keep the
output outside the checkout. Score incomplete runs as exploratory.

```sh
p=evals/brain-life/sections
out="$(mktemp -d)"
node --import tsx "$p/follow.mts" dry > "$out/check.jsonl"
# Manual inference only
node --import tsx "$p/follow.mts" live "$GUARD" > "$out/pair.jsonl"
```

Match completed rows by `bank`, `id` and `packed`. Each `started` row
must correspond to a recorded call digest. The harness checks delivered
IDs, bodies and revisions. The `scores` fields measure mechanical
coverage. Repeat the blind review separately for new replies.
