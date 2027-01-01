# Do two records explain different parts of the question?

A high score for an original can mean it names the right topic.
A second original might just repeat that information. Try treating a
question as a direction to reconstruct. If two pages cover different
aspects of a question, can we account for more of that direction
together, without giving either a negative weight?

[Residual evidence selection](https://arxiv.org/abs/2611.19220)
motivates scoring what the second source adds.
[SkillSight](https://arxiv.org/abs/2607.18785) motivates comparing a
match with its local background. [Search for Coverage](https://arxiv.org/abs/2605.28522)
and [CoverageBench](https://arxiv.org/abs/2603.20034) motivate evaluating
complete sets separately from individual relevance. This tests our own
two-source geometry on questions about fictional personal records.

## Decision before fitting

Keep the [same eligibility and legal sets](SELECTION.md), upper bound of
two records and 1,500 units per request. Do not relax a visibility or
qualification rule. Keep each original as a single 1,024-byte direction,
rounded to signed eight-bit integers. Encode the question once after
removing the literal page title where present. Use the same local
[embedder and text limits](../semantic.mts). Only the original text
enters the vector, without an instruction from a writer or a guessed
answer. All questions, records and labels in this phase are development
material.

Compare three families of evidence scores. The lexical model uses only
the existing features. The second model also sees relevance of the weaker
and stronger selected record, their strengths relative to the mean
over all candidates, and a margin against any unselected record. The last
model adds the best cosine attainable by a nonnegative combination of
the selected originals, the gain over the stronger one alone and the
similarity between the two records. Keep the lexical features and
the existing training perturbations for all three.

Use seven fixed fits per model. Leave out a different development book
each time, including its alternatives. For a candidate set, compute the
probability that the set contains a sufficient answer, including a
singleton when a pair was proposed. Charge 0.05 for the second record.
Use the second lowest of those seven scores for each possible set. Pick
the highest such value, abstaining on ties or at a value below 0.60.
This tolerates one dissenting fit. It does not give a confidence bound.
Compare with the all-book lexical model. Include matched and double-byte
ordering, with ties kept together. Do not choose a cut using the test
scores. [Score-stratified risk](https://arxiv.org/abs/2612.33482) and
[limits of calibration](https://arxiv.org/abs/2606.29054) motivate testing
stability without promising a guarantee when the topic changes.

Fit on the 600 ordinary requests in the short books and Ink. On Dune
and Pool, require at least 35 complete sets out of 100 answerable requests,
at least 90% complete among all openings, at most two openings on missing
facts, zero completely wrong sets for answerable questions, at most double
the original bytes and at least ten complete busy sets. To justify encoding
queries, require at least three more complete sets than the lexical panel
at double budget with no extra missing cases, and under ten milliseconds
for the warm 95th percentile per eligible selection. Report embedding costs
separately. Prefer the simpler method on a tie. Only admit an independent
comparison after passing these checks. These thresholds concern more
experimentation, not automatic deployment.

## Reproduction

Use the two candidate exports in [the replay instructions](README.md)
and the [local test embedder](../README.md). Only preparation encodes
queries and bodies. Use an empty private directory for a cold measurement.

```sh
s=evals/brain-life/sections/surface.mts
node --import tsx "$s" prepare "$study/pairs" "$study/books" "$cache"
node --import tsx "$s" measure "$study/pairs" "$study/books" "$cache"
```

## Results on the development books

There were 120 ordinary requests. Twenty ask for something missing.
Only 58 have a complete affordable answer after eligibility checks. The
original rule opened 26 sets including 18 complete sets, one partial
answer and seven missing facts. It used 20,131 bytes and found eleven
complete sets under calendar pressure. These exports use the more
recent eligibility rules. All four estimators used exactly the same
requests as each other.

Each cell gives complete sets / openings. The last two columns compare
the order offline by taking whole groups of equal scores. They use the
original total byte allowance once and twice, respectively.

| Estimator        |   Fixed | Fixed, busy | Equal bytes | Double bytes |
| ---------------- | ------: | ----------: | ----------: | -----------: |
| One lexical fit  | 12 / 13 |       3 / 3 |     17 / 19 |      28 / 40 |
| Lexical panel    | 11 / 12 |       2 / 2 |     17 / 19 |      28 / 39 |
| Cosine panel     | 13 / 15 |       5 / 7 |     16 / 20 |      30 / 41 |
| Projection panel | 12 / 14 |       5 / 7 |     15 / 20 |      30 / 41 |

Every incomplete fixed opening concerned a missing fact. The shorter
view repeated the ordinary totals. At double budget, each panel opened
nine missing facts and two partial answers. Projection put a completely
wrong set first for one question when the cutoff was removed. It supplied
no additional complete set over individual cosines at double budget. None
of the fixed readers reached the target in ordinary or busy conditions.
Keep the comparison here, with fresh books still reserved.

The 381 packed originals took 390,144 bytes of vector payload. Of
373 different questions and 381 texts, 111 and 161 were already cached.
Computing the remaining embeddings took 59 seconds in batches. With
precomputed vectors, 1,460 selections on 73 eligible requests after five
warmups had 95th percentiles of 0.95, 1.03, 1.11 and 2.05 ms in table order.
This excludes offline fitting, embedding, storage, network and generation.
It cannot predict latency for a new question.
