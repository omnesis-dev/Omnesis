# Four originals from a compact associative index

This development study reuses the [overnight experiment](../sleep/). The reader still receives the same new arrivals and at most four historical originals. The question and the new arrivals form the search query. The reader sees the selected records in chronological order. No generated hint counts as a source.

## What changes

1. For each current original, add half the vector of its valid trigger and half the vector of its imagined future question. A record without a valid cue keeps its own vector. Normalize, store signed bytes and keep one float scale per row. [CAPSTONE](https://arxiv.org/abs/2212.09114) motivates testing generated questions for retrieval. [Research on embedding precision](https://arxiv.org/abs/2611.06859) motivates testing compression against a floating-point control.
2. Connect each original to up to five others by distinctive shared words. Only the original texts create edges. Weight terms by inverse document frequency and skip postings above 64 when making links. [HippoRAG](https://arxiv.org/abs/2405.14831) and [NexusRAG](https://arxiv.org/abs/2609.37661) motivate using connections beyond a direct match.
3. Start with a softmax over standardized similarities to the scene, scaled by 1.5. Each step restarts three quarters of the mass. The remaining quarter follows links with softmax weights from 24 times lexical cosine plus the destination's standardized scene similarity. Run six steps. Isolated records keep their mass. With a flat scene score retain the original order. [Query-aware Flow Diffusion](https://arxiv.org/abs/2605.18775) motivates conditioning the walk on the question. Our weighting, bounds and restart policy are local experiments.

## Evidence available in the development run

| Retrieval                  | All evidence, of 32 | Both versions, of 16 | Historical witnesses, of 84 | All evidence on unresolved cases, of 8 |
| -------------------------- | ------------------: | -------------------: | --------------------------: | -------------------------------------: |
| Ordinary hybrid            |                   1 |                    0 |                          26 |                                      1 |
| Original contrast cues     |                  10 |                    4 |                          49 |                                      3 |
| Scene and original only    |                   7 |                    3 |                          47 |                                      3 |
| Combined float vector      |                  14 |                    6 |                          58 |                                      4 |
| Combined byte vector       |                  14 |                    6 |                          58 |                                      4 |
| One step                   |                  15 |                    6 |                          61 |                                      5 |
| Two steps                  |                  17 |                    8 |                          62 |                                      5 |
| Six, no query steering     |                  15 |                    6 |                          60 |                                      5 |
| Six, permuted graph labels |                  12 |                    5 |                          56 |                                      4 |
| Six, query steering        |                  17 |                    8 |                          62 |                                      5 |

All methods supply 128 historical records. The last row gives the reader 62,080 bytes in total versus 62,655 with contrast cues. It gains seven complete cases and loses none relative to contrast. Two steps already reach the same counts. Each pair of cases shares a history except for one intervention. These are tuned development results from trying several scoring rules and graph variants. The cases are correlated. Getting all the sources does not establish that a reader will choose correctly or abstain.

The compact arrays use 4,023,592 bytes of codes and scales plus 156,560 bytes of links across 32 logical snapshots. The comparison counts 39,047,168 bytes for one float vector per original and three more per valid cue. This comparison counts a shared record again for each snapshot. It excludes original text, provenance, query vectors, scratch space and container overhead. The experiment keeps the full frozen cache to compare all methods. It measures neither actual disk savings nor process memory.

## Reproduce

Use the exact pinned checkout, completed development writer, vector cache and original reader from the [overnight study](../sleep/). The rank command needs only the writer and cache. Run the deterministic suite without any model. Use an absolute private scratch path outside the checkout for each new study.

```sh
npm run test:unit:vitest -- evals/universes/sacha-bellamy/_build/memory-associative.test.mjs
study=evals/brain-life/associative/run.mts
node --import tsx "$study" rank dev "$NIGHTS" "$VECTORS"
out="$(mktemp -d)/walk"
node --import tsx "$study" dry dev "$NIGHTS" "$VECTORS" "$BASE" "$out"
```

Only the next `live` command requests new, metered reader answers. Keep the model and executable quota guard from the original run. Repeat with the same output directory until all new assignments have a reservation. The first development plan reused three original deliveries and assigned 25 distinct new requests for 32 decisions. Never rerun a reserved request. Report failures, interruptions and missing usage alongside the result.

```sh
node --import tsx "$study" live dev "$NIGHTS" "$VECTORS" "$BASE" "$out" "$GUARD" 8
node --import tsx "$study" report dev "$NIGHTS" "$VECTORS" "$BASE" "$out"
```

The reader comparison uses the unchanged prompt and exact quotation rubric. Before running it, require more correct answers with complete exact proof and more pairs meeting that criterion than contrast. Require no increase in guesses on unresolved cases, choices without full evidence, or reader input bytes above 105% of contrast. A pass would warrant a new independent evaluation.

### What the reader actually did

On the frozen development trial the six-step retrieval rule improved the passages available, but the reader met the combined test on only one more question. The trial reused 3 earlier deliveries and ran 25 new distinct, metered requests with the same reader. It delivered 32 responses, with no missing requests. The number of correct decisions held at 10. A correct decision here includes declining to decide when the evidence leaves a choice open.

| Question-level result                        | Contrast cues | Six-step walk |
| -------------------------------------------- | ------------: | ------------: |
| Complete evidence in the input, of 32        |            10 |            17 |
| Correct with complete exact citations, of 32 |             4 |             5 |
| Both versions correct with proof, of 16      |             1 |             1 |
| Guesses on inconclusive cases, of 8          |             0 |             0 |
| Chose despite incomplete input evidence      |             1 |             0 |
| Declined though a choice existed, of 24      |            22 |            20 |

The new calls reported 286,094 input tokens, including 77,824 cached, and 3,517 output tokens. These numbers exclude the earlier writer and reader. The new rule missed the declared paired-decision requirement. It remains a development experiment. No independent cases were opened for it.
