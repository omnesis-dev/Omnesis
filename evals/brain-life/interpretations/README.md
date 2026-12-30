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
