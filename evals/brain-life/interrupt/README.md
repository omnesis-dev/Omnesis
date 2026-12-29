# When should a settled fact be checked again?

A change of meeting place can arrive as two words on a revised invitation.
A quotation of an old invitation, an offer to move, and a new address for
the neighbouring event may look very similar. This trial asks which particular
claims should lose answer authority until someone checks the evidence. A new
document never gets credit for replacing the fact by itself.

## Protocol 1

The development split contains 24 independent histories. The evaluation split
contains 64 fresh histories. Half in each split require at least one review.
Each history has at least two separately checkable facts. The ordinal labels
in `review` are zero-based over the concatenated facts of all pages. A
`link` names the document behind an ordinal, whether or not it changes.
`shared` puts the facts of each page together in one source. `older` denotes
a late import written before the sources behind the wiki.

- Require review for a credible current assertion incompatible with an active
  fact about the same subject, field and scope. A first-hand contradiction
  warrants review even if it does not settle who is right. Include changed
  eligibility and dependencies that limit what an old statement promised.
- Keep unrelated claims available, including siblings on the same page and
  parallel events. An equivalent restatement, another field or period, a
  quotation without endorsement, a conditional suggestion, a hypothetical,
  an explicitly historical state or a lexical coincidence is insufficient.
  Each case carries a specific reason.
- Score after the source is admitted for discovery. The test starts with
  current, uncontested proofs, then presents an independent incoming record.
  It runs without a chat model, a network service, a collector or user data.
  An explicit test attestation for the original statement substitutes for
  verification. The real parser, fingerprint, writer, cue publication, matcher,
  discovery targets, graph, planner and qualified readers run on a fresh
  migrated SQLite database. Source admission seeds a one-item batch.
  `KnowledgeEngine.next` runs with a scripted score of zero for any optional
  decision. It must offer an incoming document exactly when a mandatory
  route exists. A scripted completion supplies no additional targets.
  The engine must then offer the correct pending claims and reconciliation
  hints with the right source revision. A separate direct match allows
  comparison with the automatically recorded decisions. The matcher sees source identity, revision, live
  access scope and the database. It cannot see the rubric or the expected set.
  This measures the need for a review. It does not test whether a model would
  find, explain or complete the repair, nor the timing of a live scheduler.
- As in the engine, a possible reply is advisory. Every mandatory match is
  recorded. A **durable hit** needs a mandatory match on the exact claim, a
  pending hint on that source revision, a discovery obligation and a path to
  the page in a maintenance plan. Both ordinary and single-claim qualified
  readers must withhold the old statement at preflight and after 14 simulated
  days and 32 other documents. Serialize SQLite, close the connection and
  resume with a fresh engine. Check authority before the engine resumes
  and confirm the pending claim reaches the next review. Each background
  document runs through matching and target recording without its own batch.
  Summing the background arrivals as independent examples would exaggerate
  the sample size. Their fan-out is a separate cost.
- A **clean history** has exactly the expected pending claim set and planned
  pages, exactly the intended authority loss at both times and no incidental
  routes. A clean negative requires zero mandatory work. Crediting a useful
  but overbroad match only at the claim level makes collateral loss visible.
- Before recording, probe exclusions for the incoming and prior accounts.
  Replay selected work to check idempotence. Then revoke and restore the
  incoming account, edit the same document to unrelated text, return to its
  previous text under a fresh revision, rematch, and delete it. Probe rejected
  stale work, restoration, authority and the original wiki throughout. No
  check should turn a routing hint into a write to the wiki. Attempt the
  same selected write under revocation, after edit, after the text returns
  and after deletion. All four must fail with a revision conflict.
- `reviewBytes` counts UTF-8 bytes of the engine's first serialized wiki
  frontier items. `pendingClaims` includes additional siblings a broad
  page review can require without suspending their answer authority.
  `ambientTargets` counts distinct documents paired with pages. The two
  precision rates divide first matches or durable hits by all mandatory
  matches. Recall divides durable hits by all changes. Report no ratio for
  a zero denominator. The latency sample covers the first direct matcher
  call per history. Background mean uses all 32 arrivals per history.
  Diagnostic groups overlap. Groups below four histories are omitted.

## Frozen comparison

Use two arms with the exact same inputs and evaluator. The evaluation data
are kept separate from development tests. Publish aggregate results only.
The positive criterion is at least one additional clean positive per eight
positive histories, rounded up, with more durable hits, no fewer clean
controls, no more spurious mandatory matches, no more incidental targets
and no more than one additional planned page per additional durable hit.
Both arms must complete every history with all initial proofs eligible,
zero errors and zero lifecycle failures. An invalid run cannot win.
A regression is measured against the same control even if the control is
already strong. Timing is descriptive only. This small, authored stress test
estimates performance on its cases, not population prevalence.

Run the development split with
`NODE_ENV=test OMNESIS_LOG_LEVEL=error node --import tsx evals/brain-life/interrupt.mts demo`.
Use `sealed` only once both versions and the protocol are frozen. Run
`node --import tsx evals/brain-life/interrupt.mts compare control.json candidate.json`
on the two redirected JSON reports. The report identifies the exact split
and method by digest. Unit tests exercise the harness with public examples
and artificial scoring inputs. Neither a quality threshold nor the evaluation
cases belong in correctness CI. A valid comparison exits zero and reports
the decision in `accepted`. Invalid inputs or runs exit with code 2.
