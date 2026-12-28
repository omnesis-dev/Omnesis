# One blind Brain Life qualification

Use a fresh, private scratch **child path** outside Git and the full commit ID
of the clean, development-frozen candidate. Use this one path for every
invocation. Keep its contents private. Captures include questions, replies,
read passages and judgments. Do not commit them or inspect individual files.
The terminal prints aggregate results only after all five suites close.

Run from the candidate worktree. Supply the approved absolute quota guard in
`GUARD` and the selected full commit ID in `CANDIDATE`. The guard must be an
executable file protected against group and public writes.

```sh
umask 077
vault="$(mktemp -d)"
run="$vault/qualification"
node --import tsx evals/brain-life/dialogue-qualification.mts freeze "$run" "$CANDIDATE" "$GUARD"
node --import tsx evals/brain-life/dialogue-qualification.mts live "$run" "$CANDIDATE" "$GUARD"
node --import tsx evals/brain-life/dialogue-qualification.mts report "$run" "$CANDIDATE"
```

Save the path and the fingerprint returned by `freeze`. Freezing creates the
directory, checks the five complete [rosters](holdout-roster.mts), validates
the indexed originals and binds the journals to this candidate, directory,
guard, model, rubric and assignment. The binding includes a digest of the
sanitized model entry and managed CLI version. Each capture or grading batch
checks its actual prepared catalog against that same digest before admission.
After every successful quota check, the bridge verifies the prepared file
byte for byte before reserving a model call.
The report can be read without a model catalog. Freezing makes no model call. Only `live`
can run owner chats and independent judgments. It rechecks the candidate
and enforces the external quota guard for every model call. Progress counts
work done in the current invocation without showing case identifiers or scores.

If the guard stops the run or the process exits early, resume with the same
`live` command and saved values when permitted. Do not freeze again, copy
journals, remove receipts or start a second scratch directory. The lock and
at-most-once reservations apply within the designated vault. A different
empty vault is a separate run. Keep this one under a single operator's control.
A refusal before any model reservation leaves the item pending. Reserved
interruptions and failed calls count as failures and cannot be retried.
Running `live` after completion only verifies the result. `report` makes no
model call and reports `pending` until the whole run is terminal.

The static suite has 28 questions. The four stream suites have 33, 15, 18
and 100. Each chat gets a fresh synthetic gateway. Stream cutoffs apply
before indexing. An original enters on arrival and disappears at withdrawal
or replacement. The user message specifies that same UTC cutoff. The
gateway's internal clock and recency scoring still use wall time.

All capture work precedes grading. The [originals-v2 judge](dialogue-judge.mts)
gets one answer with its verified quotations and grading key. A verified
packet exceeding 100,000 UTF-16 code units counts as an `oversizedGrade`
failure. The answer remains delivered and its reads count. No judge call
is reserved for it, and grading continues with the next eligible answer.
Invalid receipts or source evidence still stop verification. Reference
answers and evidence keys never enter the gateway or the answering model.
The primary denominator includes all 194 assignments, including failed
and interrupted attempts. Use `withEvidence` as the denominator for
`acceptedProof`. Check the separate chat and judge usage counts for missing
observations before interpreting cost.
