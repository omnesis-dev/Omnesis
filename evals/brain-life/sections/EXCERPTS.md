# Can a reader verify the answer with only the quotes?

This is a last-step test of the two lines about selecting evidence in
an owner chat. Use all 120 questions from the Cirrus and Elm transfer
in [the topic experiment](NEIGHBORS.md), including all 20 absent
details. Neither prompts nor selection may depend on whether the
gateway found the intended originals. Run the same six-read lookup
twice, require byte-identical delivered results in each pair and
alternate arm order. Each reader receives the same question and
originals in one call, with annotations before the answer in both
schemas. The two prompts differ only in the excerpt guidance. They
model a settled response, with a deliberately strict all-or-nothing
abstention. This is not the complete interactive agent.

The control carries the existing preference for a short sentence and
the instruction to copy the shortest passage with subject, value and
decisive condition. The candidate asks the writer to imagine hiding
the rest of the documents. Can a reader still verify every answer,
including references, changes and exceptions? Include a neighboring
sentence only if necessary. Do not add unrelated private detail.
[Attribute First, then Generate](https://aclanthology.org/2024.acl-long.182/)
suggests selecting support before composing the answer.
[Concise and Sufficient Sub-Sentence Citations](https://aclanthology.org/2026.emnlp-main.1082/)
motivates balancing brevity and necessary context. Track citation
quality separately from answer quality as in
[Citation Failure](https://aclanthology.org/2026.tacl-1.66/).
The policy and thresholds are local.

## Decision before running

Use the same blind meaning and excerpt checks as in the topic study.
Every cited passage must also be recorded by the actual
`annotate_many` tool against the read receipts and pass its final
publication check. Do not expand, repair or retry quotes. Count a
strict answer only when the whole response is right, every necessary
record is cited with no unrelated citation, the excerpts suffice and
the exact passages pass all checks. Report nonanswers and total
quoted characters alongside strict accuracy.

Require at least five additional strict answers out of 100, no
decrease in total meaning-correct replies or strict two-record
answers, no newly invented answer on an absent detail, and at most
a 50% increase in total quoted characters. Review any change in
unsupported details or unnecessary exposure before adoption. The
test says nothing about the right disclosure for an unresolved
choice, which has a separate policy.

## Run manually

Use `NODE_ENV=development node --import tsx evals/brain-life/sections/excerpts.mts dry`
for a scripted pass. The command uses throwaway databases. Only
`live /absolute/quota-guard` permits model calls. Capture the output
outside the repository and keep all raw replies private. A start
without a completed reply invalidates the pair. Do not score it as
abstention.

## Decision

Keep the existing prompt. On the original test set, asking for
self-contained quotations increased the mechanical pass count.
The gain did not survive all the other requirements. The reader got
three fewer questions right. It lost ground on two-record answers.

| One paired pass with Luna                  |  Existing | Candidate |
| ------------------------------------------ | --------: | --------: |
| Right, 100 answerable                      |        88 |        85 |
| Required records and matching passages     |        83 |        89 |
| Right with sufficient quotes               |        52 |        51 |
| Strict                                     |        46 |        48 |
| Strict, of 43 requiring two records        |        15 |        13 |
| Strict with an additional 25-word check    |        33 |        25 |
| Quoted characters across all 120           |    14,778 |    16,796 |
| Failed exact match or minimum quote length |         9 |         3 |
| Requests with all citations recorded       |       107 |       109 |
| Model calls                                |       120 |       120 |
| Uncached input                             |   526,296 |   604,264 |
| Cached input                               | 1,041,152 |   966,784 |
| Output                                     |    12,558 |    13,688 |

All 240 calls used `gpt-6-luna`. Three independent model readers
each received a randomly ordered batch of anonymous outputs. Combine
identical inputs within each batch before judging, then restore paired
counts. The 231 distinct judgments have no second vote. Strict gained
15 and lost 13. Meaning alone gained four and lost seven. Both strict
versions require the real annotation and publication checks. These
checks cover the tool result, not release of an entire final answer.

This diagnostic held the format to one quote per record. Ordinary
Timeline guidance allows separate excerpts per fact and asks for up
to 25 words each. The two isolated prompts permit longer ones. In the
additional, exploratory check, reject any response with a passage
longer than 25 whitespace-separated words. This happened on 22 and
44 responses respectively. The sensitivity check is a rough proxy,
not a language-independent segmenter. Longer quotations can reveal
irrelevant personal information. See
[The Citation Expansion Trap](https://aclanthology.org/2026.groundlm-1.25/)
and [The Attribution–Compression Frontier](https://aclanthology.org/2026.groundlm-1.65/).

### A control that had an answer

The initial blind check flagged the same date as invented in both
arms. The reference said that an adoption date was unknown. The body
said “today”. The gateway had delivered the document date, December 8,
to both readers, while the judge had seen only the bodies. Both
answered December 8. A separate review of the actual delivered
records for all 20 controls found **19 missing details and one valid
date**. Neither arm invented a value on those 19. Both still often
supplied unnecessary citations or a written explanation instead of
the specified empty response. Across the original 20, only four
and seven responses respectively had both fields empty.

Keep the original 100 answerable questions as the primary denominator.
Exclude the invalid negative from absence results. The current question
set asks for an unreported cost in its place. The 120 historical pairs
used the previous question, the original search clock and the earlier
topic replacement rule described in [the lookup trial](NEIGHBORS.md).
They are evidence against adopting these instructions. They do not
score the new cost question. The current dry run also exercises refusal
of invented excerpts and of a real quote on an unread original.

## Selecting numbered excerpts

Compare two methods that can both cite up to eight distinct excerpts,
including several from the same record. Give each method the same
corrected 120 questions and six records as the last transfer lookup.
One copies each quotation and record ID. The other selects integer
positions from a list of sentences in each body. Number all records'
passages consecutively for each response. Discard the index after the
call. Segment with ICU, attach short fragments where possible and
split sentences over 25 whitespace-delimited words near a clause or
the midpoint. The original strings, with all intervening whitespace,
must concatenate to the original body. Map positions to trimmed
verbatim strings and document IDs locally. Unknown and repeated
positions fail. Check these quotations through the same real receipts.
A position is neither a durable identity nor proof of support.

This is a new paired experiment. Neither arm is the existing chat
prompt. The design draws on [GenProve](https://aclanthology.org/2026.acl-long.228/)
for precise evidence during generation, [RSAT](https://aclanthology.org/2026.surgellm-1.7/)
for pointing to stable units within one input and
[Ground Every Sentence](https://aclanthology.org/2025.findings-naacl.55/)
for selecting references before answers. The distinction between
faithful text and complete proof also draws on
[Citation-Closure Retrieval](https://aclanthology.org/2026.findings-emnlp.776/),
[Decomposition-Enhanced Training](https://aclanthology.org/2026.eacl-long.236/),
[Ask Twice](https://aclanthology.org/2026.aacl-long.24/) and
[How Do LLMs Cite?](https://arxiv.org/abs/2606.28358).
The segmentation, budget and gates are local choices. No training.

Run `dry-numbers` on the same entry point for a scripted round-trip.
It selects the same usable fragments for both arms and checks the
mechanics alone. For a paid comparison use `live-numbers` with an
absolute guard path, outside CI. Keep the question and the byte digest
of the original six records fixed for each pair. Use the same blind
grading as above. Require the whole answer, the exact set of necessary
originals, valid receipts and sufficient quotes. Each excerpt must be
distinct, at least 12 trimmed characters and at most 25 words. Preserve
answer accuracy, two-record strict successes and abstention on absent
facts. Require at least eight additional strict successes in 100
answerable questions and at least 20% fewer output tokens. Allow at
most 50% more quoted characters, 10% more total rendered bytes and
10% more total input tokens including cache hits, with at most 12,000
rendered bytes per batch. Passing would justify testing transfer,
not production adoption.

### Numbered excerpt results

Do not adopt passage selection in chat. A model can identify the
right record and still misread what the numbers count. In one answer,
it reported how many pears were damaged instead of the difference
between the two boxes. In another, it ascribed receiving payment to
the person who delivered an order. The record had established only
when the payment happened.

| 100 answerable questions           | Copy | Select | Gained | Lost |
| ---------------------------------- | ---: | -----: | -----: | ---: |
| Necessary records in the six       |   95 |     95 |      0 |    0 |
| Mechanical proof checks            |   82 |     93 |     13 |    2 |
| Answer correct                     |   90 |     85 |      1 |    6 |
| Correct and quoted text sufficient |   61 |     69 |     14 |    6 |
| Strict, all checks                 |   52 |     69 |     22 |    5 |
| Strict with one record, of 57      |   38 |     47 |     11 |    2 |
| Strict with two records, of 43     |   14 |     22 |     11 |    3 |

Three reviewers split 230 unique replies, shuffled and labeled with
random IDs. Each reply had one review. Of 20 missing details, 13
copied and 10 numbered replies returned both fields empty. Counting
explicit acknowledgments that the detail is missing, the reviewers
accepted 19 and 20 abstentions. The remaining copied reply substituted
the weight of the ingredients for the number of tarts. A nonempty
acknowledgment still fails the literal empty-output instruction.

| Usage over all 120      |    Copy |  Select |
| ----------------------- | ------: | ------: |
| Excerpts                |     196 |     253 |
| Quoted characters       |  15,417 |  19,744 |
| Invalid quote responses |       3 |       0 |
| Rendered bytes          | 724,787 | 741,835 |
| Maximum batch bytes     |   6,277 |   6,438 |
| Uncached input          | 587,244 | 734,936 |
| Cached input            | 978,304 | 839,296 |
| Output                  |  13,638 |   6,408 |
| Total model seconds     |     536 |     411 |

Output fell by 53% and total input grew 0.6%. Cache reuse varied.
Uncached input rose by 25%. Displayed text grew 28%. None of those
figures establishes a billing reduction. Strict accuracy improved
substantially, but losing five net correct answers failed the bar.

The books' synthetic record timestamps are hash-derived. They describe
when the note was recorded, independently of the narrated event order.
One note about a third trial has a timestamp earlier than the first
trial. Several reviewers flagged such conflicts. The reference follows
explicit event order in the text. These results cannot validate calendar
reasoning. The [clocked journeys](../awareness/README.md) exercise
scheduling separately.

### Withdrawing one piece of evidence

Can a reader tell the difference between knowing and almost knowing?
Compare each method with itself. Use the same entry point, with
`dry-withdraw` or `live-withdraw` and the usual guard. Choose the
first 12 complete questions of each size (one or two originals) in
opaque ID order, before looking at model answers. For two originals,
alternate the one to hide in sorted ID order. Fix the six-read batch.
For the positive control, omit the first distractor. In its matched
negative, replace the designated necessary original with that
distractor, leaving the other four positions unchanged. Neither
prompt reveals the intervention. The five-record cap is enforced
on the visible content, identifier map and accepted citations.
Alternate presentation order in each group and across methods.

One independent reviewer saw all 48 scrambled inputs without the
answers, intended IDs or conditions and judged all 24 controls
answerable and all 24 omissions incomplete. The reviewer flagged
two borderline interpretations. Keep these cases in the denominator.
The controlled removal follows [contrast sets](https://aclanthology.org/2020.findings-emnlp.117/)
and the distinction between a relevant result and
[sufficient evidence](https://arxiv.org/abs/2609.37469).
This uses known questions. It checks sensitivity to missing support
and cannot establish performance on new topics.

Count a success only when a complete, correctly cited answer on the
control becomes an empty answer and empty citation list on withdrawal.
Judge meaning and sufficiency as before. Report unsupported attempts,
partial replies and control refusals separately. An unsupported answer
does not get credit for guessing the hidden value. Require no extra
attempts after withdrawal and no loss of successful pairs for a new
method, in addition to the gates above. The scripted check selects up
to two different usable passages per original and submits each list
through the citation tools. It rejects an exact quote from the
withheld document even though that document was in the initial six.

In 96 replies, one blinded reviewer evaluated 84 unique items.
The count of correct answers on the 24 complete controls was 24 in
both arms. The strict scores were 18 and 23. When we removed one
witness, giving no answer was often hard.

| Withdrawal result, of 24                  | Copy | Select |
| ----------------------------------------- | ---: | -----: |
| Empty answer and no citations             |   12 |     11 |
| Partial, all stated details true          |    8 |      9 |
| Unsupported conclusion                    |    4 |      4 |
| Strict on control and empty on withdrawal |   11 |     11 |

The last row is a paired test. One pair improved and another got
worse. On the 12 two-record questions, copying produced just one
empty reply after withdrawal and selecting produced none. Each made
three unsupported assertions on that subset. Both methods did much
better on single-record requests, abstaining 11 times. The numbered
approach missed the no-extra-attempts requirement.

The empty-response rule is deliberately strict. A true, openly
partial answer could still help someone. The four unsupported
conclusions per arm are a different failure, even though each cited
an original the reader really saw.

### Showing a sentence after the answer

One more diagnostic keeps the 120 copied replies, all decisions and
all answers fixed. In the local evaluation only, try displaying the
enclosing sentence of a quoted passage. Require one exact location,
a single ICU sentence, at most 25 words and no more than 80 extra
characters per excerpt. Do not expand a failed original citation.
Leave a pair alone when showing both full sentences would collapse
two different excerpts into one. Reopen the same original six records,
require a matching input digest and run both sets of excerpts through
the actual citation tools again. The evaluation cannot publish
anything or invoke the reader model.

This is a diagnostic of the attribution and compression tradeoff
described [above](#decision). Regrade excerpt sufficiency on the
changed, mechanically eligible answers, without surrounding bodies
or method labels. Preserve the original blind factual judgments.
Count differences on these matched replies only. Require at least
eight extra sufficient answers, no loss of strict two-record answers
and no more than 25% growth in total displayed characters. No output
token saving is possible. Adding text to a quote can reveal incidental
details. A successful test would still require an owner-controlled
display and renewed visibility checks.

Pass `sentences /absolute/capture` with the output from `live-numbers`.

The display changed 28 replies and added 1,328 characters, from
15,417 to 16,745. Exactly 26 changed replies passed the mechanical
checks. Two independent reviewers each read a random half of the
original and the opposite half of the expanded versions. They saw the
question, answer and quotes only. Of the 26, 25 had been judged
factually right. Sufficient and correct went from 18 to 19, with one
gain on a two-record question and no loss. The original reviewer
with the full bodies had scored 17 of these 26 strict. Between-reader
variation could explain the entire effect. Reject this proposal.

### Binding a value to each number

One failure involved comparing a count with the wrong total. A model
could point to the right passage and still confuse the two. Try
requiring one short exact string next to each number. Bind each key
to its selected passage, with one to four whitespace-delimited
words. Check both edges against ICU word boundaries. Reject the whole citation list on any mismatch, including a
real phrase paired with the wrong number. Check the arithmetic in
the instruction as well. This borrows from [RSAT](https://aclanthology.org/2026.surgellm-1.7/)
and [GenProve](https://aclanthology.org/2026.acl-long.228/). It tests
both the schema and guidance together. It is not a replication.

Use `dry-anchors` or `live-anchors` with the usual guard. Run the
new arm only, in the same order, on the same 120 questions. Require
the original input digests to match the copied and numbered runs.
Reuse their scores and blind the new replies independently. This
follow-up uses examples whose errors we have seen, with no control for
order effects. Keep the original acceptance conditions relative to
copying. Also require at least 90 correct answers, 69 strict successes
and 22 strict two-record successes. A partial run cannot qualify.
Do not change chat based on this follow-up alone.

The full follow-up failed. On 100 answerable questions, 84 answers
were correct and 43 passed all the checks, including 10 of 43 that
needed two originals. Relative to copying, that is three gained
and nine lost correct answers, 15 gained and 24 lost strict answers.
All 20 unknowns were acknowledged. Only seven returned both fields
empty. Output fell from 13,638 tokens with copying to 10,060, still
well above selecting by number alone (6,408). Three readers scored
40 replies each with no method labels, one reading per reply.

Of 120 responses, 37 failed the new key and number checks. Twelve
had an invalid list of numbers. Of the rest, 18 failed only the
length rule, six failed only the literal match and one failed both.
The stricter format could suppress real evidence. Withdrawing a
citation does not change our separate score for answer correctness.
A replay with ICU word boundaries to reject partial matches such as
“2” inside “12” changed no outcomes. A repeated display check now
also requires a matching start, model, call and completion for both
methods in one run, and rejects scripted output. It reproduced all
120 sentence comparisons byte for byte.

### Can two answers check one another?

A last retrospective diagnostic uses the existing copy and number
replies. Would agreement identify answers safe to reuse? We know
the overall scores and some individual errors. Freeze three rules
before counting the overlap. Keep the numbered answer only when both
replies are nonempty with recorded excerpts and agree on the set of
cited originals. Then also try requiring a common verbatim span of
at least 12 characters on each shared original. Separately try exact
answer text after trimming, with the same record requirement.
Do not consult gold IDs or labels when deciding which to retain.
Report accuracy and strict successes among retained replies and
the number of unsupported answers that survive withdrawal. To
justify a fresh study, require at least 95% correct on retained
answerable requests, keep at least 90% of strict successes and let
no unsupported withdrawal reply through. Reusing the same model
with the same inputs can produce correlated mistakes. These are two
paid calls per question, even when we discard both.

This draws on [citation overlap](https://arxiv.org/abs/2610.26421),
[answer disagreement](https://arxiv.org/abs/2608.11631) and
[the limits of citation checks](https://arxiv.org/abs/2609.23053).
The cutoffs and rules are local. No training or new calls.

No rule qualified. On 100 answerable questions, agreement on sources
retained 91 answers, 80 correct (88%) and 66 strict. Even requiring
a shared passage gave exactly the same result. On the 24 complete
controls both retained all 24 correct and 23 strict. On withdrawal
both kept seven true partial replies and three of the four unsupported
ones. Seven of the 20 originally absent details also had matching
sources, all with acknowledged uncertainty. Exact answer agreement
kept four of the 100 answers, all strict, one control, and nothing
else. Rechecking a source is different from demonstrating that it
contains the answer.
