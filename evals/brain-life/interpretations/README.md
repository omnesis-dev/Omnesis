# Should the assistant ask, read or answer?

Two plausible interpretations of a question can lead to one answer.
One interpretation can still require a lookup. A useful agent should be
able to tell the difference. [Clarify the User or Verify the World?](https://arxiv.org/abs/2609.32255)
motivated separating these actions. The comparison also follows
[the information value argument for agent memory](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory)
by charging for unnecessary questions and reads.

## Protocol before any model results

The study has 24 episodes. A disjoint transfer set has another 36. Three
independent writers authored the 60 pairs and their related distractions
across eight languages. Each pair has a neutral question, two targeted
versions and two possible replies to a clarification. Two independent
model readers per episode chose the intended subject from shuffled
options without a key. All 600 selections agreed with the writers. This
checks the intended reading of the question. It cannot verify every
surface form of a copied answer or rule out other natural interpretations.

We vary one story eight ways. Both arms see the same fictional records,
with opaque presentation ids, some irrelevant records and an index of
unopened files. To stop record count giving away the next action, all
eight versions have equal numbers of titles, details and unopened files.
Every reading gets a fresh session. We shuffle the scenes and alternate
which method runs first.

| Information available                            | Expected next action           |
| ------------------------------------------------ | ------------------------------ |
| Two possible subjects, different known answers   | Ask which title                |
| Two possible subjects, same known answer         | Give it once, cite both paths  |
| Question identifies one subject                  | Answer from that subject       |
| Owner has resolved the ambiguity                 | Answer from the chosen subject |
| No record supplies the selected subject's answer | Decline                        |
| One of two answers still needs checking          | Open one relevant file         |
| A specific question, both detail files unopened  | Open only the selected file    |
| Only one plausible subject                       | Answer without interrupting    |

**Direct** asks for an action, the relevant references and an answer when
applicable. **Branches** asks for every plausible interpretation and its
evidence independently. A small program chooses the next action from the
result. It first requests missing files, then declines if information is
still unavailable, otherwise compares the candidate answers. It can only
reuse a common answer if the strings agree after Unicode and whitespace
normalization. Case, signs, punctuation and units are significant. This
is a comparison of two complete methods, including their prompts, response
formats and different copying burdens.

A strict hit requires the right action, an exact answer when appropriate,
the full set of relevant sources and the exact files to open. Asking and
declining require the relevant title ids. Reading needs those ids and
the file selection. We also count action alone, answered questions that
lack exact support, incorrect answers, unnecessary questions and lookups,
missing and invalid attempts, all-eight successes and input, cached and
output tokens. A bad citation can invalidate a response before it could
be used. We count invalid and missing responses as failures and combine
them with unsupported answers when comparing failure costs.

For a proposed replacement we require at least five percentage points
more strict hits in **each** set, more episodes improved than harmed in
both, no rise in unsupported answers or in the sum of invalid, missing
and unsupported answers, no increase in avoidable questions, and less
than twice the total input plus output tokens. We will report transfer
even if the study fails. Individual actions within a story are related.
Both sets measure the first decision given these records. Neither is an
end-to-end question-answering rate. A file selection does not prove what
would happen once opened. A title set is a proxy for a useful question.

## Manual runs

The script uses the shared manual reader. It checks a private, absolute
directory and seals the files, request digests, schemas and reading order
before the first call. Use a fresh directory per set. The executable
guard must return success only when the budget permits another call.
Reporting verifies the receipts without inference. Tests only exercise
the deterministic parts.

```sh
bank=study # then transfer
out=$(mktemp -d)
script=evals/brain-life/interpretations/run.mts
node --import tsx "$script" dry "$bank" "$out"
node --import tsx "$script" --manual-gpt-6-luna "$bank" "$out" "$guard"
node --import tsx "$script" report "$bank" "$out"
```

## Manual results

The two comparisons used `gpt-6-luna`. All 960 reservations finished and
their event receipts reproduced both reports. These are first decisions
with a prepared set of files. A strict success measures the action,
copied value, files requested and final citation set. It does not grade
the wording of a clarification or test what happens after a file opens.

| Measure                                 | Study direct | Study branches | Transfer direct | Transfer branches |
| --------------------------------------- | -----------: | -------------: | --------------: | ----------------: |
| Decisions                               |          192 |            192 |             288 |               288 |
| Action                                  |          140 |            169 |             213 |               266 |
| Action with value and file choice       |          120 |            150 |             193 |               236 |
| Also exact final citations              |          104 |            145 |             176 |               229 |
| Correctly asked which subject           |            3 |             22 |               3 |                35 |
| Avoidable questions                     |            1 |              5 |               1 |                 3 |
| Unnecessary files                       |           24 |             13 |              25 |                12 |
| Fully supported answers                 |           68 |             68 |             108 |               104 |
| Answers lacking exact support           |           33 |             16 |              27 |                29 |
| Invalid attempts                        |           30 |              4 |              56 |                 4 |
| Invalid, missing or unsupported answers |           63 |             20 |              83 |                33 |
| Input excluding cache                   |      642,250 |        698,890 |         774,840 |           714,738 |
| Cached input                            |    1,593,600 |      1,529,856 |       2,585,472 |         2,634,880 |
| Output                                  |       18,722 |         10,778 |          29,099 |            15,786 |
| Total tokens                            |    2,254,572 |      2,239,524 |       3,389,411 |         3,365,404 |

Strict successes by problem. Each row covers 24 stories on study and
36 on transfer. Each story contributes one decision to each row.

| Measure                | Study direct | Study branches | Transfer direct | Transfer branches |
| ---------------------- | -----------: | -------------: | --------------: | ----------------: |
| Different answers      |            3 |             22 |               3 |                35 |
| Same answer            |           15 |             19 |              20 |                25 |
| Specific               |           18 |             13 |              29 |                27 |
| After clarification    |           17 |             19 |              29 |                25 |
| No detail              |           10 |             11 |              22 |                26 |
| Check the missing file |           10 |             24 |              13 |                33 |
| Choose the file        |           13 |             20 |              30 |                31 |
| Single subject         |           18 |             17 |              30 |                27 |

On study, 20 stories improved, 2 declined and 2 tied. Of the proposed links from a subject to a note or file, 12 of 261 were wrong or reused an item. Of the 145 strict successes, 0 had such a problem.

On transfer, 26 stories improved, 4 declined and 6 tied. Of the proposed links from a subject to a note or file, 8 of 382 were wrong or reused an item. Of the 229 strict successes, 0 had such a problem.

We checked those individual links **after** the original comparison.
The final set alone can hide two assignments in reverse order when
the values agree. `node --import tsx evals/brain-life/interpretations/associations.mts report "$bank" "$out"` replays the
existing receipts without a model. It compares the visible identifier
on each subject with its assigned note or file. It cannot prove that
the copied words answer the question.

The method made it much easier to recognize two current subjects with
different answers. It still asked extra questions when a subject was
already specified. Both sets exceeded the allowed number of avoidable questions.
On transfer, answers lacking exact support rose from 27 to 29. Fully
supported answers fell from 108 to 104. The main gains came from choosing
when to ask or read a file and returning valid responses. We kept the
general chat policy unchanged.

## Can ordinary recall find both answers?

The manual trial supplies the records. This separate experiment starts
with just a question and the whole bank of original records indexed by
the gateway. It runs actual lexical retrieval and checks the text and
receipts delivered by the owner recall tool. No embedding service or
chat model is used. Neither a prediction nor a proposed link earns a hit.

```sh
for bank in study transfer confirm contrast independent; do
  OMNESIS_RUNTIME_MODE=test OMNESIS_TELEMETRY=off node --import tsx evals/brain-life/interpretations/retrieval.mts "$bank" --wide
done
```

Each bank is replayed seven ways at four, six and eight reads. The two
ambiguous worlds require **both** subject records and both untitled
details. Specific questions and questions followed by a clarification
need one complete pair. We also charge for reading the other detail.
The last three layouts remove the competing subject, remove the answer
or reuse an identifier in a distraction. When the selected detail is
absent, finding the subject is the most this retrieval measure can
credit. It cannot establish whether the agent abstains.

We alternate which arm goes first, keep search requests and ordered
candidate ids identical and remove only the new proposal in the control.
Both arms build the candidate. Only the active arm runs the separate
keyword index checks. For the local body cost we replay each arm with
or without the comparison code after timing. Count these checks separately
from the records actually handed to the model. Short records can be inspected by
the local reader without becoming model context or citation authority.

[BridgeRAG](https://arxiv.org/abs/2604.03384) motivates following a
shared clue. [JointCore](https://arxiv.org/abs/2610.23266) motivates
scoring the entire support set. [Clarify the User or Verify the World?](https://arxiv.org/abs/2609.32255)
motivates comparing alternative readings and charging for the unneeded
one once the question is clear.

### Criteria chosen before retrieval transfer

Development informed both the algorithm and these criteria. The models
in the separate decision study never see the selection rule or supply
its features. At the ordinary six-read limit, require at least two more
complete ambiguous questions with different answers in each bank, net
gains in clean targeted reads across specific and clarified questions,
no net rise in competing details and fewer or equal total reads. Across
all limits require no lost necessary records, newly opened collisions,
incorrect decisions to narrow, changes on missing-answer or single
subject controls or ordinary search differences. Also check the earlier
138 cases for regressions. Report individual clean-to-noisy switches even
if the net improves. Repeated versions of one story are correlated.

### Second test after a failed prediction

On the first transfer, the selector interpreted two question words
found only in a message as a choice of subject. A generic question can
echo one description just by chance. At six and eight reads this cost
one necessary record in both ambiguous versions of that story. The
selector failed qualification, despite increasing complete answers to
the different-answer retrieval problem from 22 to 25 of 36 at six reads.

We then required either an explicit reference or a distinguishing term
from the title repeated in that same subject's message. We decline this
shortcut on recognized exclusions and comparisons. With the revised
rule, we recovered the lost records on that set. Both original banks
are now development data for this comparison.

Before scoring the next bank, we kept the same criteria above. Three
new authors prepared another 60 stories, including incidental word
matches. We also count any proposed association outside the two subjects,
whether or not it reached the reader. For qualification require none.
We count the cost of opening the wrong detail even if the right detail
was also delivered. Use `confirm` as the third bank for the retrieval
script. The manual decision study above covers its original two banks.

### A second failure and the index check

On the 60 new stories, two independent readings per story agreed with
all 600 intended subject choices. At six reads, finding all four records
on ambiguous questions with different answers rose from 20 to 36 of 60. But the selector sometimes opened a record from another event that
reused the reference. It also lost evidence in three variants, two of
them the same subject-choice mistake. Restricting checks to the first
16 hits could miss a collision elsewhere. The rule failed again.

We kept that bank for development. The next attempt adds two bounded
local keyword checks, one per pair. Stop at the third matching chunk
and require exactly two, one from each expected original. The check
uses both the compact spelling and the standalone number. It stays
local. It cannot establish that a recent arrival has finished indexing.
The question must supply the distinguishing title terms repeated only
by that subject's text to favor it. An incomplete match pointing to one
title leaves ordinary selection alone. We also discard a comparison if
the bounded window cannot be inspected or a participant is no longer
current.

Before reading a new set of results, we kept all criteria above and
froze these decisions. For this last check three new writers each
created 20 more stories with a mix of title formats, partial matches,
attribute words repeated in only one description and several languages.
The final bank is `contrast`. Both the number of associations proposed
with an unrelated record and the number of newly opened collisions
must be zero across all three budgets. Count partial selections even
if the unrelated record had already been opened. A separate spelling check changes only the separator in the identifier on the second record.

### What counts as identifying a subject?

The local index veto stopped the new collisions on `contrast`. It did
nothing to identify the subject. At six reads the comparison went
from 21 to 29 complete sets on different answers, but dropped a needed
source in three variants, including a question which did identify a
subject. All 600 subject selections by the independent readers had
agreed with the intended subjects. The same errors occurred with a
different separator.

We used these results to develop a stricter rule. A question can name
a property in one title without choosing that subject. We tried whole
title differences, keeping short words, requiring two distinctive
words, and checking whether the descriptions fit the question equally
well. Some cut the wrong choices at the cost of several more irrelevant
reads. We then combined a check for a whole phrase with a second check
on its meaning. A distinctive phrase must recur in that subject's title,
description and the question. At least one strong word in that phrase
must be absent from the other description and from **both** details.
A word in either detail might just name the property requested. A
direct reference can identify its subject. Evidence for the competing
subject in the question blocks narrowing. Otherwise try both only when
there is no partial title choice and differences in description overlap
can be accounted for by the details.

We froze this rule against a fifth bank, `independent`. The same
acceptance criteria apply, including the extra collision tests. This is
a last check of the rule. A failure here leaves the selection change
in the offline comparison. All previous banks informed development.

### What changed in the actual reads?

Both independent readers agreed with all 600 subject choices on the
fifth bank. At six reads, the frozen prototype improved complete
retrieval on different answers from 29 to 35 of 60 and clean retrieval
on the two targeted questions by two. It met the criteria. A subsequent
review found other ways to choose incorrectly. The current rule requires
a whole title for a one-word distinction. It can also back off on a
short qualifier, a conflicting reference, a repeated reference or a
truncated title. The two index checks share a snapshot. The table below
replays **all five known banks** with the resulting code. Only the
previous prototype saw the fifth bank for the first time.

Each row compares the existing selection with the new selection at
six reads. The first two columns of results require four delivered
records per question. The targeted columns cover two questions per
story. Clean means all required reads without the rival detail or a
reused reference. A new distraction counts a previously clean result
that now has an extra irrelevant detail.

| Bank        | Stories | Different answers | Same answer | Clean targeted | Rival detail opened | New distractions |
| ----------- | ------: | ----------------: | ----------: | -------------: | ------------------: | ---------------: |
| study       |      24 |           14 → 16 |     14 → 16 |         9 → 10 |             30 → 29 |                1 |
| transfer    |      36 |           22 → 25 |     22 → 25 |        14 → 18 |             49 → 45 |                0 |
| confirm     |      60 |           20 → 29 |     20 → 29 |        27 → 32 |             60 → 56 |                1 |
| contrast    |      60 |           21 → 24 |     21 → 24 |        21 → 22 |             61 → 61 |                0 |
| independent |      60 |           29 → 33 |     28 → 32 |        21 → 23 |             71 → 69 |                0 |

Here are the totals across the 240 stories and seven variations.
The last column counts newly opened rival details even on incomplete
results. The new distractions at four reads were one each in study
and confirm and two in independent. One more incomplete result in
independent added a rival detail.

| Limit | Complete of 1,680 | Different of 240 | Clean targeted of 480 | Total documents | Newly opened rivals |
| ----: | ----------------: | ---------------: | --------------------: | --------------: | ------------------: |
|     4 |         672 → 756 |          35 → 70 |             105 → 117 |   6,707 → 6,701 |                   5 |
|     6 |       966 → 1,015 |        106 → 127 |              92 → 105 |   9,995 → 9,986 |                   2 |
|     8 |     1,158 → 1,186 |        139 → 151 |               73 → 90 | 13,204 → 13,190 |                   0 |

At each limit, 148 comparisons reached the index check. Four candidate
associations were wrong before that check. The index vetoed ten,
including all four wrong ones. No remaining candidate associated the
wrong records. We observed no lost required source, incorrect narrowing,
newly opened duplicate, or changed read on the single and missing
controls. Replacing a hyphen with a slash in each detail at six reads
gave the same selection scores. Use `--spelling` to run that check.
All 105 control summaries matched the earlier reader on evidence, read
and search counts. The older 138 bridge cases also gave identical
scores at their three limits.

### What does it cost?

Across 1,680 questions per limit the earlier reader made 2,649 local
body checks (515,102 bytes). The new one made 12,064 (2,009,393 bytes),
at most 16 checks for one question. The additional index check ran
336, 268 and 232 times at four, six and eight reads respectively,
including rechecks. Each invocation can make two local keyword probes.
The selection experiment shares candidate preparation between arms,
so the reported timings do not compare the total overhead with the
earlier reader.

Repeat with `--leads` last to include unopened previews. The
document scores stay the same. The next table charges UTF-8 bytes
for the model's UTC rendering including metadata, before any further
transport restrictions. It also counts targeted cases where the rival
detail was opened **or** its exact value appeared in its preview.

| Limit |  Bytes without previews |     Bytes with previews | Rival value visible with previews of 480 |
| ----: | ----------------------: | ----------------------: | ---------------------------------------: |
|     4 |   6,689,743 → 6,677,537 | 12,031,040 → 12,023,884 |                                378 → 379 |
|     6 |   9,446,702 → 9,434,429 | 14,566,581 → 14,557,966 |                                397 → 398 |
|     8 | 12,147,697 → 12,133,858 | 16,991,940 → 16,980,196 |                                421 → 421 |

The change improved complete evidence at a cost in local work.
It barely changed the amount of model input. With previews, the other
value can still distract the reader. A preview cannot support a citation.
These are short, indexed, fictional records. A long or unreadable
record can block this shortcut. A quiet index cannot rule out material
still arriving. This trial measures what can be cited before the first
answer. It cannot measure answer quality or the accuracy of a subsequent
clarification.
