# Finding the premise worth rechecking

A folding screen was measured at 86 cm. Its size determines the brace, the brace determines how to hang the cloth, and a split cloth calls for a narrow stencil. A new note questions the measurement. A user asks which stencil to take.

The earlier read already withheld permission to answer directly. It still described the packing advice as verified and pointed only to the next page. The focused read now identifies which conclusions need checking and can route the reader back to the measurement in one batch. The new note stays out of the response. The agent still needs to find the update and assess the originals before deciding what to pack.

## Reproduce

From a checkout prepared with the repository's worktree setup, run

```sh
node --import tsx evals/brain-life/consequences/index.mts
node --import tsx evals/brain-life/consequences/index.mts --ignore-rechecks
node --import tsx evals/brain-life/consequences/visibility.mts
```

For the historical control, copy this directory unchanged into a separate worktree at `ec6faa1bed3d330f44953accb005a82a2cb03be2`, prepare that worktree with `scripts/setup-worktree.sh` and run the first command there. The second command isolates the value of the pointers on the current build. The reader ignores them, while the gateway still generates them and the scorer still evaluates them. The third command tests the new feature against a separate set of visibility changes.

Both programs use synthetic data, an in-memory migrated database and the real gateway document port. The fixture scripts verification and the arrival-to-claim match. The store checks versions, witness selection and markup. No chat or embedding inference runs.

## Experiment

Six short projects each have an observation, an independent witness, a side note and three conditional decisions. Each project runs twice with identical visible claims but a different accepted witness for the alternative. A background link gives the observation no authority over the side note. The 17 interventions include individual and combined challenges, explicit preservation, deferral, source removal and past or future validity windows. Each intervention runs against the whole project and a question about its final decision.

The reader sees only the delivered pages. It takes ranked rechecks when available. For the remaining claims without qualified support it follows all supporting pointers, ignores context, combines duplicate reads and prioritizes documents shared by multiple claims. It continues breadth first for up to six rounds. The scorer alone knows the affected decisions, the challenged premise pages and their earlier originals. A round counts a set of requests that fits a `fetch_many` batch. Each individual request goes through the port. Bytes count UTF-8 JSON document bodies, including the knowledge overlay.

| Observation                                                     |   Earlier |   Revised |
| --------------------------------------------------------------- | --------: | --------: |
| All relevant premise pages in the first follow-up batch, of 306 |        24 |       306 |
| First page covers a largest set of affected decisions, of 306   |        18 |       306 |
| Reached every required earlier original, of 306                 |       306 |       306 |
| Correctly named a cause on the affected claim timeline, of 570  |         0 |       570 |
| Exact premise, action and set of affected claims, of 420        |         0 |       420 |
| Unaffected claims with a false warning, of 654                  |         0 |         0 |
| Unnecessary lookups on 102 negative cases                       |         0 |         0 |
| Wrong direct-answer permission, of 408                          |         0 |         0 |
| Follow-up document reads                                        |     2,256 |       840 |
| Follow-up rounds                                                |     1,122 |       612 |
| Bytes across first reads                                        | 2,264,364 | 2,373,318 |
| Bytes across all reads                                          | 8,668,648 | 3,820,354 |

Ignoring the pointers on the revised build reproduced 24 first-batch successes and 2,256 follow-up reads. This separates the navigation gain from the reuse of prepared statements within a read.

The revised first read cost 4.8% more bytes. Total bytes fell 55.9% and follow-up reads fell 62.8%. Neither run exposed the text or ID of a new discovery. The visibility check also kept all 72 blocked routes private and exposed all 12 authorized controls, including the reads after restoration.

These are controlled changes on six stories sharing a dependency structure. They test navigation, gate consistency and selective disclosure. They do not measure spontaneous discovery, semantic entailment, the correctness of a final natural-language answer, or the likelihood that a model will take a shortcut. Timing in the JSON is diagnostic and varies with the machine.

## Design sources

- [Wang et al., StateGraph](https://arxiv.org/abs/2611.02912) motivated changing one premise at a time and checking which decisions lose support. Omnesis follows explicit, already verified dependencies. The only eligible alternative is the branch the original verifier accepted.
- [Liu and Zhao, Memory Is a Derivation](https://arxiv.org/abs/2609.36130) motivates separating the status of original facts from the status of an inference built from those facts. This experiment checks recorded proofs and leaves evaluation of the prose to a different test.
- [Kumar, The bitter lesson for agent memory](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory) motivates reducing search hops by placing useful pointers close to a question. A route identifies an earlier premise to inspect and grants no additional authority.
