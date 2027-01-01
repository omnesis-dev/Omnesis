# What if the owner changes one detail?

One fictional situation gives two questions differing in a single phrase. An independent label for each names the one original that answers it now, or requests no automatic opening. Both questions start new owner chats both fresh and after a successful earlier citation. They never learn from each other. This uses [contrast sets](https://aclanthology.org/2020.findings-emnlp.117/) to test what changing the phrase changes in the first prompt.

Run the public demo with `NODE_ENV=test node --import tsx evals/brain-life/selectors/trial.mts demo`. Freeze both clean commits and confirm identical benchmark bytes before running `NODE_ENV=test node --import tsx evals/brain-life/selectors/trial.mts sealed "$(git rev-parse HEAD)"` once each. Keep transfer inputs, labels and logs out of development. Compare only aggregate reports with matching digests, runtime, counts and denominators.

The in-memory replay publishes short reviewed pages or originals alone. Each prior lookup fetches, annotates and cites the whole original through application tools. It starts on Wednesday 13 May 2026 at 14:30 UTC. Usually five minutes pass, sometimes seven hours or 22:30 to 01:30 across midnight. Edits replace the cited document, withdrawals remove it, exclusions change access and arrivals add the last document. Both arms use the same final state. A missing learned route stays in the denominator.

## Read the counts

- `correct` requires just the requested complete original, visible with a current delivery receipt and an exact resolvable quote. `priorRecord` counts a return to the earlier document, including a revision. `differentRecord` counts a new target. `both` requires success on both questions, including expected restraint.
- `wrong` includes opening another record alone (`wrongOnly`), alongside the answer (`mixed`), or on a no-opening request (`leaked`). `withheld` requires restraint on a no-opening request. These counts describe owner context, without inferring any external disclosure.
- `otherVisible` includes complete distractors already in standing notes. `onlyOtherVisible` means no desired text alongside them. `cleanPrompt` requires success with no visible distractor. `stale` detects the full superseded, withdrawn or excluded body. `invalid` detects broken delivery or citation checks. Titles, partial text and paraphrases may escape these checks.
- `rescued`, `lost`, `newWrong` and `avoidedWrong` pair trained with fresh within a build. `reused` counts offered return routes. No model generates an answer or sends a request. This measures the first delivery boundary on constructed cases, with no population or answer-quality claim.

## Decision fixed before transfer

Reject any candidate with stale text or invalid authority. In each arm require no increase in wrong, wrong-only, leaked or only-other-visible counts and no drop in correct for either record group, withheld, both or clean prompts. Require no increase in new wrong openings after training. In the trained arm require at least two fewer wrong openings or two more correct openings, with an improvement of at least two in `utility` (correct minus twice wrong). Report stable and transition counts separately. A relative improvement with residual wrong openings still requires safety review.
