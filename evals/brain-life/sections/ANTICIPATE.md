# Which questions could this source answer?

A note about a delivery might give the destination and leave the
arrival time open. Both questions use almost the same words. A
[local set selector](SELECTION.md) could often find the right documents.
It struggled to recognize questions that even the best match could
not answer.

Test an offline retrieval aid. Give a writer small batches of fictional
records, before it sees any requests, queries, alternatives or answer
keys. For each original ask for two questions with short exact supporting
excerpts. Pair each with a plausible request about the same event for
information that the record lacks. Drop proposals with a wrong key,
missing quotation or indistinguishable questions. Malformed packet
structure or an unknown record key rejects the packet. For a
well-formed packet, a repeated or missing key, a nonliteral quotation,
a repeated excerpt or indistinguishable questions drops that source. A literal excerpt
does not prove that the proposed interpretation is right. The near
match could also be answerable elsewhere.

Before fitting or comparing selectors, reconstruct each question,
answer key, selected page’s claim list, original content, serialized
sizes and original opening cost from the assigned library. Reject an
inconsistent export. The fact that a particular page was offered, the
documents chosen and the first gate that blocked reading are observations
of the recorded run. Rechecking the files cannot establish whether that
run ought to have offered a page.

Keep those predictions out of owner context and out of evidence.
Use a local embedder to measure the direction from the near misses to
the supported questions. Can one small vector per document steer reading
towards the right original and tell the agent when to keep searching?

[Document expansion](https://arxiv.org/abs/1904.08375) and
[HyPE](https://arxiv.org/abs/2607.29402) motivate the predicted questions.
[Hard negatives](https://arxiv.org/abs/2606.01304) and
[unanswerable questions](https://arxiv.org/abs/2608.27924) motivate
testing what happens when the generated distinctions do not match the
user's. [Expansion failures](https://arxiv.org/abs/2309.08541) motivate
comparing against direct embeddings too. This experiment adapts those
ideas to individual evidence sets. It does not replicate those papers.

## Before measuring

Use Ink, Dune and Pool for development only. Use a single generation per
packet, no revisions from the test questions and no sampling replacements.
Record costs even for rejected proposals. Score complete sets,
unnecessary originals, missed details, lookup bytes and local time.
Compare the same candidate sets with no predictions, supported questions
only and the signed difference. Include the cost of building and keeping
the index separately. Keep the same eligibility, two-document and
1,500-unit limit. An index can guide a lookup but cannot authorize it.
If development warrants a further test, freeze the procedure before
evaluating it on any independently authored books.

Use a fresh private directory per book. The dry command only writes
the request manifest. Invoking the manual model requires an external
quota guard. The reading experiment reconstructs the accepted proposals
from matching receipts locally. It cannot ask the writer to try again.

```sh
f=evals/brain-life/sections/anticipate.mts
node --import tsx "$f" dry ink "$scratch"
node --import tsx "$f" --manual-gpt-6-luna ink "$scratch" "$guard"
node --import tsx "$f" report ink "$scratch"
```

## Fixed reading procedure

Freeze the learned sets from [the selection trial](SELECTION.md), trained
on the same 600 ordinary requests. For calibration on Ink alone, omit all
60 Ink requests and their extra examples when choosing the sets. Use
only the proposed documents for the request, even if the right ones are
absent. Never use an expected answer to break ties or select a vector.

Embed the owner question after removing a literal page title. Use the
[local embedding cache](../semantic.mts) with query encoding for questions
and document encoding for the original body alone. Compare one vector per
source in each of three indexes.

- Body uses the body directly.
- Ask averages the two supported question vectors.
- Difference subtracts the average near-miss vector from Ask.

Normalize before rounding the largest coordinate to 127 and storing
signed bytes. Compute cosine again on the rounded vector. If either
pair was rejected or a vector cancels, fall back to Body for that
source and count it. Use mean similarity over the proposed set. Fit a
small logistic regression for complete coverage with [the same fitter](fit.mts)
on Ink openings, using an intercept, the standardized lexical score
and one standardized similarity. Use ridge 2 and a fixed threshold of
0.80. Include an equally calibrated lexical control. The raw selector's
score is a utility with a second-opening charge, not a probability.

On Dune and Pool report discrimination among proposed sets (AUC, tied
ranks worth half), probability error (Brier), complete and unanswerable
openings, partial evidence, total and required originals and bytes.
Report the frontier at the original byte budget and twice that budget,
with ties kept together. Include calendar pressure separately. A method
earns a fresh test if it finds at least 35 complete sets in ordinary use,
at least nine in ten openings are complete, at most two are for absent
details, bytes stay within twice the original and at least ten busy
openings are complete. To justify paying for predictions also require
at least two extra complete sets over Body at the doubled budget with
no more absent details, and at least 0.04 higher AUC. Prefer the
simpler method if these conditions fail. Measure hot scoring without
the model separately from preparing the index and encoding queries.

```sh
f=evals/brain-life/sections/discriminate.mts
# Place the three private writer folders inside "$writers" under their book names.
node --import tsx "$f" prepare "$study/pairs" "$study/books" "$writers"
node --import tsx "$f" report "$study/pairs" "$study/books" "$writers"
```

## Result on the two development books

Each column with a budget shows complete sets out of all openings.
The last count in parentheses is the number of openings for absent
details. The caps are 20,131 and 40,262 bytes pooled across 120 requests.
AUC measures whether a complete set scores above an incomplete one.
The 70 proposals included 49 complete sets. Higher is better for AUC,
lower for Brier.

| Score      |  AUC | Brier | Same budget | Twice the budget |
| ---------- | ---: | ----: | ----------: | ---------------: |
| Lexical    | .668 |  .210 |   18/20 (2) |        29/40 (9) |
| Body       | .521 |  .212 |   13/18 (4) |        26/39 (9) |
| Ask        | .530 |  .211 |   13/18 (5) |       27/40 (10) |
| Difference | .406 |  .213 |   12/20 (7) |       27/40 (11) |

Only 35 proposals were available for calibration. At the specified
threshold, **no method opened anything**. Ordering by the scores under
a shared byte limit is an offline diagnostic. Even at the doubled budget,
none reached 35. With a busy calendar the doubled allowances came to
19/24, 16/23, 18/24 and 17/23 respectively. The shorter view repeated the
ordinary result. At the ordinary budget, with separate caps for Dune
and Pool, lexical gave 7/8 and 9/11. Difference gave 5/8 and 5/11.
Pooling changes which requests fit.

All 48 manual writer requests completed with GPT-6 Luna. They consumed
290,653 fresh input tokens, 254,976 cached tokens and 25,166 generated
tokens. Predictions for 176 of 183 documents passed the mechanical
checks. The other seven used Body. Each vector index took 187,392 bytes
before keys or storage overhead. Local preparation for the three vector
conditions together took 94.1 seconds on one machine. Encoding 107
distinct requests in batches took another 12.4 seconds. With vectors
already available, the 95th percentile of 1,400 timed scoring calls per
condition was below 0.004 ms. This excludes selection and delivery.

Leave the predictions out of chat. Differencing similar questions can
throw away words that help locate a record. These results alone cannot
isolate that effect from the small calibration sample, the embedding
model or the distance between the imagined and actual questions.
