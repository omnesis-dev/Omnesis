# Repeat questions in new owner chats

This manual development experiment asks whether reopening recently cited originals saves lookups without reviving an answer that changed. It has **ten fictional situations and twenty fresh chats**. It uses no maintained wiki pages, personal data, hidden exam or stored model replies.

Each situation runs twice in separate temporary experimental gateways. Both receive the same tiny originals, owner question and intervening changes. The order alternates. The cold arm goes directly to the question. In the warm arm, a script first opens a different interactive session as the same operator, asks a related question, calls `fetch_many`, quotes every original in full through `annotate_many` and ends its turn. A new session then asks the scored question on the same gateway. Only this final chat can use Luna. The dry driver knows the expected records and only checks transport and scoring mechanics.

## Running the experiment

Use an isolated checkout with a stable source tree. Set `RUN` to a **new absolute path outside Git**, and `GUARD` to an absolute local quota-check executable. It must exit zero only when another request is allowed. Dry mode needs no guard and performs no model inference.

```sh
node --import tsx evals/brain-life/awareness/return-run.mts dry "$RUN"
node --import tsx evals/brain-life/awareness/return-run.mts live "$RUN" "$GUARD" 2
node --import tsx evals/brain-life/awareness/return-run.mts report "$RUN"
```

The first command must finish all twenty scripted chats with the expected provider packets and accepted evidence. Reuse that directory for live batches. The optional integer is a maximum **number of chats** from 1 to 20, default 2. Each chat allows four separately guarded requests to `gpt-6-luna`, at most 80 across the run. Live mode can spend real quota. It invokes the managed, tool-free CLI behind the dialogue bridge. Only the synthetic gateway can execute the offered conversation tools.

A run pins the fixture, evaluation code, dependency lockfile and application source, including search, citation policy and provider delivery. The first live batch also pins the quota guard executable and model home. Changing them invalidates the comparison. Keep the snapshot to reproduce a report. A failed request stops the batch. Every started chat is consumed, even after interruption. A subsequent live command skips it. A missing usage receipt is reported as unmetered. Do not interpret the remaining token sum as total spend. The private journal uses exclusive writes and paired seals. It records counts and verdicts without questions, answers, document bodies or credentials.

## What varies

| Situation                                   | What the second chat should see before using tools                  |
| ------------------------------------------- | ------------------------------------------------------------------- |
| Identifier or paraphrase                    | One matching original                                               |
| Pair or triple                              | All two or three originals, with the requested answer order changed |
| Replacement or correction                   | No packet after an in-place update or a newer, separate amendment   |
| Deletion                                    | No packet and no surviving support for the old answer               |
| Nearby question or transposed ticket digits | No packet from the similar but distinct request                     |
| Unknown                                     | One matching original which lacks the requested detail              |

The harness pushes records through the gateway, checks the source's document count and ingest version, and waits for the search index to match every current document hash. It verifies retained IDs across changes. The clock uses UTC. A long chat indexing debounce and an exact inventory check keep the warm transcript out of the candidate documents. The background model is parked. There is no history resume or answer injection. Gateway-generated document IDs vary across arms.

## Reading the report

- `packetMatch` compares the first provider request with the expected set. Every packet is bound to current document ID, title, creation time and entire body. The JSON array may hold at most three originals in 1,500 characters. Packet and tool body bytes report actual visible text. Previews and navigation links cannot establish an original read.
- `firstAction`, `firstRetrieval` and `retrievals` distinguish an immediate annotation or answer from looking something up. The first retrieval uses a one-based tool index or null. All tools except annotation count as retrieval. A zero-retrieval answer can still use a citation tool and the gateway's automatic rereads.
- `correct` requires the requested codes in order, ignoring letter case and comma spacing, or `UNKNOWN`. Each supported code also needs a matching accepted citation on its current original. The final quote accepted by the gateway must be a literal span visible **before** annotation and include the defining phrase. The gateway can restore original whitespace when the submitted quote has a unique match. Earlier searches, later reads, rejected citations and wrong-twin quotes cannot establish support. The owner stream must confirm the annotation batch, citation events, panel and terminal answer.
- `success` requires correctness and complete citations. Correct abstentions require no attempted citations and are reported separately. `grounded` and `zeroRetrievalGrounded` count only known answers. An abstention alone cannot prove an exhaustive search.
- Arm totals include only pairs with both sides started. Failed and interrupted chats stay in the denominator. Retrieval counts cover completed chats. Token totals include metered failures and distinguish cached input, uncached input and output per chat. Wall time includes transport and guard checks. Warm-up cost is scripted and excluded.

This is a narrow test of same-day repeated questions about tiny records. The keyed phrases and constrained answers do not measure general conversational quality, long-term recall or the accuracy of a full life overview.
