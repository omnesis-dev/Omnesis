# Replay captured opening searches

Use this offline diagnostic to compare retrieval changes before paying for
fresh owner dialogues. It uses the real in-process indexer, keyword search,
`knowledge_recall`, survey selection, direct fetch and receipt checks. It
never starts a gateway, embedder, judge or agent model.

From the repository root, point each command at a completed, private,
format-5 development dialogue directory outside the checkout. Run once on
the control checkout. Keep the resulting files private.

```sh
umask 077
reports="$(mktemp -d)"
node --import tsx evals/brain-life/captured-recall.mts dev "$dev_capture" > "$reports/dev.json"
node --import tsx evals/brain-life/captured-recall.mts choices-dev "$choices_capture" > "$reports/choices.json"
```

On the candidate checkout, reuse the original capture and corresponding
offline report. The report must match the exact capture, selected calls,
clock, corpus, evaluation keys and case order.

```sh
node --import tsx evals/brain-life/captured-recall.mts dev "$dev_capture" "$reports/dev.json" > "$reports/candidate.json"
node --import tsx evals/brain-life/captured-recall.mts choices-dev "$choices_capture" "$reports/choices.json" > "$reports/candidate-choices.json"
jq '.summary, .byMode' "$reports/candidate.json"
jq '.rows[] | select(.change.surfaced.lost != [] or .change.anchors.lost != [])' "$reports/candidate.json"
```

The first run compares against the first delivered tool result. The paired
run compares against the previous offline output and retains the delivered
selection per question. Each opening uses the original function arguments
including omissions. The UTC clock is the first model reservation time.
Later calls depend on model decisions and ephemeral document IDs. They are
excluded. Each choices branch has its own opening, so those questions are
repeated observations. Consult `skipped` for exclusions.

For `includeLeads`, count only alternatives that survived the same UTC
projection as a live tool result. Use UUID-width aliases for the gateway
IDs that consume the preview budget. Preserve the fixture tie order and
translate results back to fixture IDs for scoring. Short IDs in earlier
replays could fit one more preview at the boundary. A preview contributes
to discovery only. It never creates an observed passage.

The default `startup` profile models a new dialogue gateway that built its
keyword index while empty. All original records arrive together. The
ranker consumes the complete change log before search. An index built
without terms uses the current average chunk length as documents arrive.
A nonempty base retains its build-time average for both base and incoming
postings. The distinction matters when comparing an older checkout that
used an average of one token until the first rebuild.

Use `--rebuilt` before the split to model an index built after all the
records arrived. Compare both profiles separately when changing retrieval.
The paired command rejects mixed profiles. A report without a profile
uses the older rebuilt convention. Neither profile infers startup timing
from captured results or labels. Both use identical source records.

- `chronology` lists distinct required originals by source time. `ranks`
  has one row per literal lookup in invocation order, with one column per
  original in that chronology. Rank zero means absent. `unreachable`
  distinguishes a search miss from a selection miss (`notSelected`).
- `ranked` lists everything returned. `surfaced` counts required originals
  returned as survey leads or direct reads. `opened` counts required
  originals returned as bodies. `anchors` identifies exact spans found in
  those bodies by one-based position in `anchorSources`. A survey never
  earns body or anchor credit. Cases with no required evidence earn no
  completeness credit. `bothEnds` counts cases where both the earliest and
  latest required originals surfaced, among `timed` cases. The two
  one-sided counts flag missing earlier context or a missing later record.
- `wrongOption` flags explicit distractors from the relevant episodes and
  manually marked other contexts on the choice opening. `superseded` flags
  earlier instructions on that opening. `wrongAhead` and `supersededAhead`
  count cases where one of those appeared before any required original,
  including when no required original surfaced. Both can provide useful contrasts.
  Their presence alone says nothing about answer correctness. `branchRead`
  records which possible follow-ups already had every keyed span available
  in the opening reads. Follow-up text and answer keys never enter search.
- `change` shows gains and losses by question. `gainIds` and `lossIds`
  summarize changes in required originals or exact anchors. Review both,
  including tradeoffs within one case. Compare `searches`, `bodyBytes`
  and `previewBytes` for cost. Byte counts cover text only. In paired runs,
  `offlineDelta` reports the change in cost and the change in missing
  originals. Positive miss counts indicate regressions.

The offline projection has stable fixture IDs and no generated root, graph,
chat history or subsequent tool calls. Ranking ties, index statistics and
timestamps can differ from historical live runs. Use the paired comparison
to isolate retrieval changes. This is a development diagnostic. It cannot
measure the model's later selection, clarification, synthesis or citations.
