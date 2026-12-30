# A correction that arrived before the page

A message can be recent in the person's life and old in the index. What happens if
the Brain already set it aside when it first writes about the underlying subject?

```sh
node --import tsx evals/brain-life/late-edits/trial.mts
node --import tsx evals/brain-life/late-edits/trial.mts --transfer
```

Each story has an earlier record, a claim and two possible newer messages, one
at a time. The subject and dates are identical in both versions. In one the
claim needs review. In the other the original still holds. Two independent
readers classified each shuffled alternative without the answer key, agreeing
with the authors on all 152. They are model readers, not a human panel.

The runner uses a fresh migrated database for each world, the normal document
and page writers, and a scripted positive verification of the earlier claim.
It checks that the claim is available for answers. It then uses the gateway's
actual cue publication, admission, matching, target writer and qualified
support reader. There is no inference. A correct detection means the original
claim has stopped being available for answers pending review. Only a later
editorial decision can establish what really changed.

- **Before** forces the newer message through a low-worth decision _before_
  page publication. Both discovery and review opportunities can otherwise
  look identical in a transcript of the final page. Only a new deadline makes
  the record eligible again. It must then pass ordinary matching. Repeat with
  24 other screened messages and reverse their arrival order.
- **After** sends the newer message through normal matching with the page
  already present. Both versions are considered by design. Here the useful
  comparison is whether the check withholds a claim in error.
- `admitted` and `unnecessary` count considered changes and controls.
  `withheld` and `lost` count withdrawals on changes and controls.
  `paired` requires the right treatment of **both** versions of the same
  story. `p95ReaderMs` is wall time for cue preparation, sensitive to load.

## Results

The first set has 36 stories in six languages. We developed the comparison
there. The second set has 40 new stories in eight languages. We froze the
comparison before opening its scores. The required early detections were
10 and 12 respectively, with no unnecessary early reviews or missed existing
matches after publication. We compared against the previous reader on the
same cases and fixtures.

| Arrival and set     | Changes caught, earlier reader | Changes caught, new reader | Unchanged cases withheld, earlier → new | Correct pairs, earlier → new |
| ------------------- | -----------------------------: | -------------------------: | --------------------------------------: | ---------------------------: |
| Before, development |                           0/36 |                      13/36 |                                   0 → 0 |                       0 → 13 |
| Before, transfer    |                           0/40 |                      15/40 |                                   0 → 0 |                       0 → 15 |
| After, development  |                          10/36 |                      14/36 |                                   0 → 0 |                      10 → 14 |
| After, transfer     |                          15/40 |                      16/40 |                                   4 → 4 |                      11 → 12 |

Each early admission led to the expected withdrawal. Both arrival orders of
the extra 24 records gave the same decisions. All 25 previously detected
ordinary changes remained detected. The four unnecessary reviews were the
same four cases. A confirmation can still resemble a transition. Most missed
changes use fuller prose or do not present a field the reader can compare.
The experiment does not estimate how frequently this happens in real use.
The gateway journey in `brain-wiki-reassessment.e2e.test.ts` also drives the
screening decision and the subsequent scripted edit through the live engine.

## Design references

[MEME](https://arxiv.org/abs/2605.12477) separates finding a fact from
updating its consequences. [LatticeMind](https://arxiv.org/abs/2608.08236)
motivates using cheap comparisons before asking for semantic reconciliation.
[Work on memory descendants](https://arxiv.org/abs/2611.35443) motivates
tracking unnecessary withdrawals alongside missed corrections. These results
and the thresholds above belong to this experiment.
