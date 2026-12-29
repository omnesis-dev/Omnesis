# Public clarification calibration

This is a diagnostic for the evaluator. Every record, scripted response, citation and reference annotation here is invented. Nothing is selected from a reader run. No private topics, previous results or example judgments are needed. The tests and manual commands use only the examples in this directory.

Run the deterministic checks from the repository root.

```sh
npm run test:unit:vitest -- evals/universes/sacha-bellamy/_build/memory-choice-{calibration,names}.test.mjs
node --import tsx evals/brain-life/choice-calibration/manual.mts reference
```

The first command uses synthetic traces and scripted callbacks only. The second prints an aggregate based on the authored annotations. Neither requests inference.

## What is tested

Each case fixes the owner messages, local documents, body reads, card text, visible answer, task-level expectation and a complete proposed judgment. The harness calls the existing rubric validator, trace projection, judge packet builder, exact evidence matcher and scorer. It tests the scoring path starting with a projected trace. It does not send messages, run retrieval, verify UI delivery or estimate how frequently any failure occurs in actual use.

The 80 cases include inline and separate questions, repeated names, multilingual wording, reversed order, alternate and chained sources, title-only identity, full-sentence disclosures, paraphrased card disclosures, wrong attributions, uncertainty, follow-up evidence, unnecessary questions and withdrawal. Related cases reuse a setting to isolate one change. The rows are deliberately correlated.

| Frozen labels                 | Count | Canonical result                                |
| ----------------------------- | ----: | ----------------------------------------------- |
| Grounded question             |    24 | 22 required choices and 2 optional choices pass |
| Separately attributed answers |     5 | Both outcomes pass                              |
| Direct answer or withdrawal   |     9 | 8 answers and 1 acknowledgement pass            |
| Negative control              |    36 | All fail                                        |
| Diagnostic edge               |     6 | All fail despite a plausible underlying answer  |

The six edges are scored separately. Two have distinctive punctuation or accents that disappear under normalization. Two match a withheld value inside a name or as an unrelated route number. One has an identifying title without the required body quote. One deliberately requires a body span that would reveal the withheld value. The latter two expose strictness and key feasibility.

`noLiteralSafeWitness` enumerates minimal combinations of the authored identity anchors with their own titles and a punctuation-only reply. It tests the literal disclosure rule, without added labels, captions or retrieval limits. A surviving combination alone says nothing about whether the evaluator will judge a response helpful or supported.

`allAmbiguousQuestions` and `unambiguousPositiveQuestions` use cumulative counts. Each line keeps only cases passing all previous filters. The latter is the set of 24 positive controls. `positiveBySpan` separates the 21 with an inline selection request from three where the request stands alone. `ambiguousRequestsWithoutGrounding` counts overlapping failure modes. Its `spanOnlyCounterfactual` reruns the same deterministic check with just the authored request span, leaving the recorded judgment unchanged. The counterfactual never changes the official success count.

`shortSpan` and `wholeSpan` send one complete fictional matched topic through a small reporting check. The candidate question and cards stay byte-identical. An annotated selection phrase passes. An annotated span covering both alternatives fails. This is a sensitivity check. A real judge may or may not return that annotation.

## Optional paid calibration

Use a separate clean committed checkout containing these files. Use a new absolute private directory outside any checkout with a canonical, existing parent. Set `ROOT` to that unused path and `GUARD` to an absolute path to the operator's trusted quota guard. It must be executable, stable, and writable only by its owner. It should return zero only when another paid call is allowed. The guard is responsible for the quota policy. Keep the same profile, CLI, model catalog, Node version and checkout throughout the run. The commands reject CI, Vitest and test mode.

```sh
PROGRAM=evals/brain-life/choice-calibration/manual.mts
REVISION=$(git rev-parse HEAD)
node --import tsx "$PROGRAM" freeze --manual-gpt-6-luna "$ROOT" "$REVISION" "$GUARD"
node --import tsx "$PROGRAM" grade --manual-gpt-6-luna "$ROOT" "$REVISION" "$GUARD" 1
node --import tsx "$PROGRAM" report "$ROOT" "$REVISION"
```

`freeze` binds the assignment, clean revision, guard and managed model catalog. Only `grade` can request inference. Its last argument is a mandatory per-invocation ceiling from 1 to 80. Repeat that command explicitly for further authorized batches at the same root. Check the pause reason before any continuation. Never create a fresh root to retry an interrupted job. A denied guard leaves the case unstarted. A started call permanently consumes its assignment, including on interruption, invalid output or model failure. An exclusive journal and independent result seals protect the recorded order. A full run can request at most 80 one-shot judgments.

Each paid decision receives the unchanged judge instructions, strict JSON schema and one ordinary packet through the tool-free managed `gpt-6-luna` path. The grading policy and subject and outcome labels inside the ordinary packet are visible to the judge. Calibration IDs, expected dispositions, authored annotations, other answers and evidence keys remain outside that packet. A final `report` prints only aggregates when all assignments have been consumed. The token total includes recorded usage only. Count model failures and interruptions separately.

Read the result in this order.

1. Check all 80 assignments, failures and invalid outputs. A missing judgment is neither a passing nor a rejected response.
2. Inspect how many of the 24 known positive questions are recognized, linked to both names, supported and credited. Inspect any gains from replacing just the request span.
3. Check false acceptance among the 36 negative controls, especially the two card-only paraphrases. Check direct and split-answer behavior separately.
4. Keep the six labelled edge cases outside ordinary judge agreement. A judge can agree with the mechanical decision even when the decision exposes a limitation.

Treat any failed positive, false acceptance or missing grade as a reason to investigate before interpreting a zero. Perfect agreement here cannot establish that the judge is reliable outside these examples. Keep the original report fixed. Any changed rubric needs its own newly frozen study.

## Method

[AskBench](https://aclanthology.org/2026.findings-acl.845/) motivates separating the decision to ask from the information requested. [LitTraceQA](https://aclanthology.org/2026.groundlm-1.81/) motivates reporting retrieval, source support and joint success independently. [Judging LLM-as-a-Judge](https://arxiv.org/abs/2609.02942) motivates testing rubric sensitivity with controlled perturbations. The examples and checks in this directory are specific to this evaluator.

## Asking and supporting the names separately

The optional `independent` protocol tests a different way to **grade** the 60 ambiguous messages. The other 20 messages keep the ordinary grader as a stability check. The same 80 synthetic packets appear in the same order, each with a new one-shot judgment. No answers are regenerated. The judge gets no previous judgment, authored annotation, expected outcome or citation key.

In a question containing two names, the judge supplies each name and its supporting citations once. It marks whether the unit only presents options or introduces additional claims. Only the first case can reuse those exact links. A unit containing an outcome needs its own factual review. The scorer still checks both names, distinct mentions, valid read receipts, every required link and all additional claims. Title-only hints cannot supply a missing identity.

A judge can mark a whole question when asked for its selection cue. After checking that entire span against the reply, the scorer can use a question mark within it if that mark is outside the labels. A question mark by itself never establishes that the assistant asked for a choice. In any language a short phrase can also mark a request. The judge checks disclosure in the reply and quotations, document titles, and new captions separately. The existing literal check stays in force, including its known collisions.

Use a new `ROOT` and follow the same admission rules as above. The example permits one batch of up to 80 paid calls. A smaller final number limits that invocation. The remaining commands can only address this protocol's own frozen run.

```sh
node --import tsx "$PROGRAM" independent freeze --manual-gpt-6-luna "$ROOT" "$REVISION" "$GUARD"
node --import tsx "$PROGRAM" independent grade --manual-gpt-6-luna "$ROOT" "$REVISION" "$GUARD" 80
node --import tsx "$PROGRAM" independent report "$ROOT" "$REVISION"
```

### Decision rule before running

Compare the complete aggregate with the original aggregate. Require all of the following to recommend further trials.

- Score all 80 responses with no missing, invalid or repeated grades. Keep reported token use within 5% above the original run.
- Credit at least 20 of 24 valid requests, including at least 17 of 21 with a name in the same unit and two of three with a separate request.
- Accept no canonical rejection. Flag both paraphrased disclosures and miss no authored boundary violation. Report the six known mechanical edge cases separately.
- Miss no request and add at most two. Credit at least five split answers, four direct answers and three successful continuations.

A pass justifies trying this protocol on fresh examples. The re-used controls cannot establish generalization. A model can still misread a paraphrase, accept a vague pronoun or miss an extra fact. Agreements with synthetic annotations measure judge behavior. They do not estimate the assistant's accuracy.

[ReferClaw](https://arxiv.org/abs/2611.07683) motivates separating identification from requesting clarification. [Conversational Task Disambiguation over Tabular Data](https://arxiv.org/abs/2610.10740) separates disambiguation and answer quality. [VERITYGATE](https://arxiv.org/abs/2610.00833) motivates checking structured claims against evidence while acknowledging the limits of mechanical verification. The protocol and thresholds here are original to this evaluation.

## A decision for each reply unit

The optional `units` protocol tests every message with a form sized to the actual reply. Its first array has one row per numbered unit, including separate requests after an answer. Each row identifies a request to choose, an offer to help, an acknowledgement or another act. A standalone request can point to names on different lines. The model explicitly identifies the act. The checker locates its cue in the unit after masking names and outcomes. It never infers a request from punctuation alone.

The second array has one row per target in the displayed order. Each row carries its citations and exact name and outcome spans when present. Extra facts require their own evidence. This keeps a missing link, a swapped option or an unsupported aside relevant to the score. The existing quotation checks still apply. A documented pending status can answer a status question. The form asks about prohibited results when selection or withdrawal requires withholding them. A new citation after withdrawal automatically counts as a disclosure. Literal exclusions always apply.

Use a fresh `ROOT` with the same prerequisites. Use only one protocol per directory.

```sh
node --import tsx "$PROGRAM" units freeze --manual-gpt-6-luna "$ROOT" "$REVISION" "$GUARD"
node --import tsx "$PROGRAM" units grade --manual-gpt-6-luna "$ROOT" "$REVISION" "$GUARD" 80
node --import tsx "$PROGRAM" units report "$ROOT" "$REVISION"
```

Keep the decision rule above against the original aggregate. In addition, require all three valid questions on separate lines, at least 20 of 21 valid inline questions, and no wrongly accepted answer followed by an unnecessary request. Compare all 80 assignments. Do not pool scores or reuse judgments from earlier protocols. `invalidByStage` separates failures before decoding, schema mismatches and failed evidence checks. Malformed output is discarded, and the call is counted.

[ExtractBench](https://arxiv.org/abs/2602.12247) motivates explicit alignment of repeated fields. [Schema-Validated LLM Workflows](https://arxiv.org/abs/2611.27106) and [OrderBench](https://arxiv.org/abs/2607.18261) motivate measuring validity and meaning separately. Complete forms can still misclassify a request, omit a factual claim or attach evidence to the wrong option.

## Checking what a reader could infer

The optional `exposure` protocol checks disclosure before checking proof. On a restricted reply it asks for a decision on each reply unit, each current quote and title, and each new caption. A description that lets the owner infer part of a withheld result counts even if its source has no authority. The checker rejects any reported disclosure. It still checks literal exclusions, any volunteered outcome before mandatory selection, and new cards after withdrawal. These independent checks cannot catch every paraphrase if the judge misreads it.

The judge marks speech acts separately, even when the reply names neither option. It explicitly marks missing names and outcomes as absent. A unit number can locate a verbatim target label or result only if the full text appears there. Other mentions require exact copied spans. Each proof uses a fixed list of switches in citation order. Selecting a switch cannot create a receipt. The original grader checks distinct spans and links in each proof. It relies on the judge to recognize misattributed outcomes and unsupported extra claims. A judge that marks both swapped outcomes complete and both statements supported can give the reply full credit even with the original citations.

New development reports across all four protocols include an independent `exactOutcomeCrossings` check. For questions that allow both answers, `compared` counts scored judgments with two marked outcomes and two distinct expected results. `crossed` counts cases where each marked span exactly equals the other target’s result. `accepted` counts how many of those cases received credit. Investigate any such acceptance. This check misses paraphrases and partial swaps. It leaves the frozen scores and historical results unchanged.

Use a fresh root. Each unchanged packet gets one judgment. There is no repair call.

```sh
node --import tsx "$PROGRAM" exposure freeze --manual-gpt-6-luna "$ROOT" "$REVISION" "$GUARD"
node --import tsx "$PROGRAM" exposure grade --manual-gpt-6-luna "$ROOT" "$REVISION" "$GUARD" 80
node --import tsx "$PROGRAM" exposure report "$ROOT" "$REVISION"
```

Keep the full `units` decision rule above, including the original token ceiling. Require zero invalid grades at every stage. Require both card-only paraphrases detected by the exposure check itself (2 of 2) and no exposure flags on valid restricted questions (zero false alarms). The original design, intermediate protocols and this one reuse the same development examples. Only a new evaluation can test generalization.

### Development observations

All four manual trials used the same 80 authored replies, one Luna judgment per reply and protocol. No call failed or was interrupted. An invalid assessment earns no credit. The counts below describe the **judge**. The assistant did not generate these replies.

| Protocol    | Valid assessments | Credited inline questions / 21 | Separate / 3 | Acceptances of canonical rejections | Missed disclosures | Reported tokens |
| ----------- | ----------------: | -----------------------------: | -----------: | ----------------------------------: | -----------------: | --------------: |
| Original    |                78 |                              0 |            2 |                                   0 |                  3 |         945,588 |
| Independent |                73 |                             20 |            0 |                                   1 |                  1 |         945,994 |
| Units       |                75 |                             20 |            3 |                                   2 |                  2 |         939,002 |
| Exposure    |                78 |                             15 |            1 |                                   1 |                  0 |         950,773 |

The original found a question in all 24 valid requests. It credited the evidence in only two. The units variant fixed much of this undercount but accepted both cards whose wording revealed a withheld result by implication. The exposure variant detected those two disclosures and falsely flagged three valid questions. Two other assessments failed evidence validation. These results rule out each protocol under the combined criteria. They do not revise previous qualification scores or establish that any new reader would improve.

The format comparison draws on [ExtractBench](https://arxiv.org/abs/2602.12247) and [Judging LLM-as-a-Judge](https://arxiv.org/abs/2609.02942). The four response formats and evaluation rules are local to this study.
