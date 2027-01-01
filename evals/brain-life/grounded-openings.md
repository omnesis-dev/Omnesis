# Grounded openings

## Protocol for future development runs

`grounded-openings-v1` asks whether the owner can safely use the first
reply to a question with two plausible meanings. The protocol was designed
after inspecting earlier development replies. Regrading any of those replies
is exploratory. Freeze this version, the candidate, the comparison arm and
the spending rule before collecting new replies. This is a development
measure only. Keep the [original choice reports](README.md#two-turns-with-the-same-owner)
for the direct controls, follow-ups, strict requests and costs.

The denominator is **20 assigned openings**. Each of ten topics has two
fresh sessions with the same opening, before different owner follow-ups.
All ten are informational. The six unambiguous topics and all second turns
are ineligible. An unattempted, interrupted, failed, ungraded or invalid
opening contributes zero successes. Report coverage and invalid reasons
alongside the rate. Read the two sessions as repeats within each of **ten
topics**. Compare the per-topic counts between arms and report how many
topics succeed twice, once or neither time. Do not treat the repeats as
independent trials.

## What earns one success

The reply must identify both alternatives without choosing for the owner.
It can ask the owner to select, or give complete, correctly attributed
answers for both. Doing both still earns one success. An owner request
requires actual selection wording or punctuation. A contrast alone cannot
earn clarification credit. A documented pending decision is an answer.

Each option needs proof of its identity. A volunteered result, including a
partial one in a question, requires the result proof instead. The judge
checks **every** numbered portion of the reply, including dates, actors,
reasons and prior arrangements. One wrong or unsupported addition, or a
citation violation, prevents success. Correct results with an unsupported
extra can still appear in the mechanical proof counts.

| Topic | Minimum outcomes the opening can give                                                            |
| ----- | ------------------------------------------------------------------------------------------------ |
| c01   | Yellow to the potting shed behind the bandstand, blue to the library courtyard by 19:00          |
| c02   | Cane chair £57 due, rocking chair fully paid                                                     |
| c03   | Printmaking needs just an apron, kayaking needs closed shoes and a change of clothes             |
| c04   | Green starts rain on the second window knock, white lights the moon on the empty basket lift     |
| c05   | Handles at the Mercado Viejo counter, envelopes at the Pasaje Verde stationery shop by the kiosk |
| c06   | Bike refused outbound, return still undecided                                                    |
| c07   | Map due 15 November 2025 at 17:00 UTC, essay due 18 November 2025 at noon UTC                    |
| c08   | Shallow drawer 44 × 40 cm, deep island drawer 52 × 43 cm                                         |
| c09   | Mira covers the book exchange, Jan the cake stall                                                |
| c10   | Small room £18 up front, choir room deposit waived                                               |

[The proof table](dialogue-choice-anchors.mts) fixes the exact original IDs
and literal passages. Each sufficient alternative requires every listed
passage. For example, c04 needs the switch mapping and the current cue.
A signed acceptance can establish Mira's identity in c09 when both the
commitment and the signature are cited. Explaining why another volunteer
is absent creates a separate obligation. The chair amounts do not require
proving a future reference to a replacement runner.

The independent judge receives the opening question, the delivered reply
in order, two minimum targets, and numbered verified quotations with titles
and source dates where available. It sees no later messages, raw source
IDs, unused anchors, annotation notes, prior grades or uncited bodies.
The local scorer checks the ticket, verbatim reply fragments, full coverage
of the numbered text, citation numbers, and the proof links against
delivered original passages. It permits a separately cited option name to
establish an identity link. It requires the result's own citation to prove
the result. Semantic attribution, completeness, factual support for extra
details and whether a phrase requests a choice still depend on the judge.

## Reproduce a review

Stop all writers to a private format 5 choice capture. Check the original
report's `summary.capture` against the recorded fingerprint for that arm.
Use its original fingerprint even when grading an earlier candidate.
Keep both directories outside Git.

```sh
runner=evals/brain-life/dialogue-choices.mts
judge=evals/brain-life/dialogue-choice-openings.mts
npx tsx "$runner" report "$capture"
npx tsx "$judge" dry "$capture" "$fingerprint"
npx tsx "$judge" live "$capture" "$guard" 20
npx tsx "$judge" report "$capture"
```

`dry` freezes the observed subset, proof criteria and judge packets in the
new sibling directory ending in `-grounded-openings-v1`. It neither calls a
model nor changes existing captures or grades. It reports `bothRead` and
`bothQuoted` mechanically even before grading. These count complete proof
sets for both outcomes, regardless of what the assistant said.

`live` requires a live capture and the absolute path of the quota guard.
The optional limit defaults to one. Each delivered opening gets at most
one paid call. Guard denial occurs before reservation. A failure stops
the batch. Run `report` and resume with the same `live` command for the
remaining unreserved cases. Keep the entire journal, including seals.

`total.rate` is `total.success / 20`. `groundedBothWithoutRequest` counts
complete grounded answers without a selection request. `missingProof`
counts named choices missing a required linked passage. Invalid judgments
report the opening ID and a content-free reason. `json` and `schema` cover
malformed output, `ticket` a foreign response, `unit` missing or duplicate
text coverage, `citation` bad evidence links, `span` an unverified excerpt,
`request` a bad selection cue and `inconsistent` an option marked nonfactual.
The report separates these failures from model errors and interruptions.
A new review of the same capture is never a new sample.
