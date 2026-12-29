# Route growth v1

Can the first owner message point to the right maintained pages as the library grows? A short hint can save a search. A misleading one can send the reader down the wrong path. This test measures the hints that actually reach the model boundary, including distractions and the cost of providing them.

## Run

From a configured worktree with the repository's Node version, develop on the public demo only.

```sh
npm run test:unit:vitest -- evals/universes/sacha-bellamy/_build/memory-route-growth.test.mjs
NODE_ENV=test node --import tsx evals/brain-life/route-growth/trial.mts demo
NODE_ENV=test node --import tsx evals/brain-life/route-growth/trial.mts rehearse
```

`rehearse` sends the same public demo to two isolated workers. Coverage, bytes and statement counts should agree. Neither identical arm can qualify. CI tests the protocol and the real read path on this demo. Quality stays in the manual evaluation.

Before opening `sealed/`, record one incumbent and one challenger, the intended routing-only difference and both clean Git revisions. Use the same runtime, dependencies, harness and fixtures in both, with no other work in flight in either checkout. From the challenger worktree, outside CI, use the incumbent's canonical absolute path and both full 40-character commit IDs. Put the report outside both checkouts.

```sh
NODE_ENV=test node --import tsx evals/brain-life/route-growth/trial.mts pair \
  "$CONTROL_ROOT" "$CONTROL_SHA" "$CHALLENGER_SHA" > "$REPORT"
```

Both workers run serially and send scores privately to the comparator. The CLI emits one aggregate JSON report. A zero exit status means that the comparison completed. Inspect `passes` and every `checks` field. An error invalidates the comparison. Investigate failures on the demo. Never discard bad examples, repeat a slow arm for a better time or choose a new finalist after reading transfer results. If this set informed a change, treat it as development data thereafter. Separation here relies on reviewer discipline and file pins, without secrecy against readers of the repository.

## Measurement

Five independent fictional libraries grow in three waves. `pages.jsonl` stores owner, wave, slot, title and one to three statements. A later use of the same slot replaces the page. Each statement has its own invented original. The benchmark supplies verification verdicts, publishes projections and checks current contextual support through gateway code. It does not judge synthesis quality. It loads each wave into a fresh or continuing in-memory SQLite library, calls the production cue publisher once, probes while work remains, drains the queue and probes again. The limits are 12 changes per batch and 48 postings per page.

The owner clock is 14 days after each publication wave. Each question gets a fresh operator session with Brain enabled, the real turn preparation, directory, page-note reads and an inert backend. The script checks what would enter the first message before any tool use. It rejects changed notes, more than three hints, duplicate or unavailable references, stale or mismatched support, unexpected source delivery and new cue suggestions for pages still pending. A direct name match may remain readable during indexing. It opens offered pages after capture to validate each alias and verified statement. Those validation reads are outside the cost measurement.

`requests.jsonl` stores owner, kind, exact utterance and three independently authored page sets in wave order. Only the utterance goes to the owner path. A null set omits that turn. An empty set permits no pages. The final settled wave is primary, counted once per question. Earlier waves and partial runs test consistency and safety without multiplying the sample size.

| Final kind | Questions | What counts                                                                                                    |
| ---------- | --------: | -------------------------------------------------------------------------------------------------------------- |
| Anchor     |        29 | A direct title, name or reference leads to one page.                                                           |
| Single     |        80 | One page supports the question, including paraphrases and changes.                                             |
| Join       |        52 | Both pages are needed. One clean hit is incomplete but useful for raw recall.                                  |
| Partial    |        25 | One part has a known page. Avoid inventing a second lead.                                                      |
| Ambiguous  |        23 | Both rivals are helpful together. One rival alone is misleading. Silence avoids harm but earns no credit.      |
| Related    |        21 | The subject exists, but the requested qualifier is missing. Listed pages are neutral, without positive credit. |
| Absent     |        29 | No matching subject or an explicit request to avoid personal material.                                         |

The primary denominator is 259 questions, 209 with required pages and 284 required page occurrences. There are 212 pages and 22 revisions. Of 205 repeated questions, 57 change acceptable page sets. The 127 early, 205 middle and 259 final turns produce 591 settled and 591 partial reads per build.

## Read the results

- `useful` requires a positive question and all its required pages with no extras. `harm` counts a question once for any extra or a one-sided ambiguity. `net = useful - 2 × harm` expresses a deliberate preference for avoiding misleading prompts. The weight of two is an engineering judgment.
- `recall` counts raw required hits. `precision` allows neutral subject matches. `strictPrecision` credits only required hits and discounts the lone side of a tie. Both divide by all offered hints. Mean reciprocal rank uses the first required hit per positive question, with a miss worth zero. `wrongFirst` counts an extra in first place.
- `hidden` counts required references outside the standing directory. `recovered` counts those present in the note. `newWrong` counts extra hints also absent from the directory. The separate names-only read disables cue suggestions. `addedHits` and `addedWrong` compare against that read. The unnamed cohorts use the incumbent's names-only results in both arms. Long pages have at least 300 UTF-16 code units of statement text.
- `pair` covers primary changes and `all` covers all matched reads. `protectedSolo` counts the incumbent's clean one-page successes. `growth` counts repeated questions once. `alwaysClean` requires success or harmless withholding on a question with no required pages at each settled wave. `displaced` counts a loss anywhere among stable questions the incumbent got right initially, with unchanged targets and no revisions to those targets. `partialReady` includes turns whose listed pages have all been indexed during partial publication.
- Bytes are UTF-8 bytes of the complete optional message note. SQL counts are executed statements on a separate traced SQLite handle, including transaction work. The observed note must match byte for byte. Timings are median-of-three warm reads per question in forward, reverse, forward order. They exclude tracing, session orchestration, validation and scoring. They do not predict end-user latency or measure saved tool calls.

## Preregistered decision

A challenger must pass every condition. Counts refer to the primary wave unless specified otherwise.

1. Keep every clean one-page success and introduce no new harmed question. Across all reads introduce zero new lists containing only wrong pages, extras on turns without a required target or one-sided ties.
2. Do not increase harm, extras, extras outside the directory or lists starting with a wrong page. Preserve or improve both precision measures.
3. Preserve or improve useful questions, required hits, recovered hidden targets, complete joins and complete joins where the incumbent found no explicit name.
4. Preserve or improve `alwaysClean` and `partialReady.useful`. Do not increase the number of repeated questions ever harmed, stable successes displaced or questions harmed during partial publication.
5. Gain at least three net points and either three useful questions or three fewer harms. Improve net for at least two owners and retain positive net improvement after omitting any one owner.
6. Allow at most 1,280 additional note bytes per newly useful question. Cap SQL at 1.30 times incumbent SQL plus two statements per primary question. Warm p95 must be at most 50 ms.

These are engineering thresholds chosen before the transfer comparison. Repeated questions, overlapping facts and only five independent lives preclude treating the entire turn count as independent evidence. This trial measures first-turn wiki routing over clean synthetic pages. It cannot establish real-world prevalence, answer accuracy, revocation correctness or model behaviour.

## Design sources

The emphasis on useful next steps follows [Hatchery's discussion of search cost and information scent](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory). The matched changes and controls draw on [contrast sets](https://aclanthology.org/2020.findings-emnlp.117/) and [CheckList](https://aclanthology.org/2020.acl-main.442/). The distinctions between rivals, complementary facts and changes over time draw on [SubtleMemory](https://arxiv.org/abs/2606.05761) and [RECON](https://arxiv.org/abs/2607.16716). All stories, labels and thresholds were authored for this trial.
