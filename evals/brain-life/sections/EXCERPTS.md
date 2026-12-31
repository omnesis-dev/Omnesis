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
