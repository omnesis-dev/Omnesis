# Repeat questions in new owner chats

This manual development experiment asks whether reopening recently cited originals saves lookups without reviving an answer that changed. It has **ten fictional situations and twenty fresh chats**. It uses no maintained wiki pages, personal data, hidden exam or stored model replies.

Each situation runs twice in separate temporary experimental gateways. Both receive the same tiny originals, owner question and intervening changes. The order alternates. The cold arm goes directly to the question. In the warm arm, a script first opens a different interactive session as the same operator, asks a related question, opens the necessary originals, runs `search_many`, quotes each original in full through `annotate_many` and ends its turn. The scripted return also checks the corpus before citing, even if it starts with every necessary original. A new session then asks the scored question on the same gateway. Only this final chat can use Luna. The dry driver knows the expected records and only checks transport and scoring mechanics.

## Running the experiment

Use an isolated checkout with a stable source tree. Set `RUN` to a **new absolute path outside Git**, and `GUARD` to an absolute local quota-check executable. It must exit zero only when another request is allowed. Dry mode needs no guard and performs no model inference.

```sh
node --import tsx evals/brain-life/awareness/return-run.mts dry "$RUN"
node --import tsx evals/brain-life/awareness/return-run.mts live "$RUN" "$GUARD" 2
node --import tsx evals/brain-life/awareness/return-run.mts report "$RUN"
```

The first command must finish all twenty scripted chats with the expected provider packets and accepted evidence. Reuse that directory for live batches. The optional integer is a maximum **number of chats** from 1 to 20, default 2. Each chat allows four separately guarded requests to `gpt-6-luna`, at most 80 across the run. Live mode can spend real quota. It invokes the managed, tool-free CLI behind the dialogue bridge. Only the synthetic gateway can execute the offered conversation tools.

A run pins the fixture, evaluation code, dependency lockfile and application source, including search, citation policy and provider delivery. The first live batch also pins the quota guard executable, model home and a digest of the sanitized model entry and managed CLI version. Each live batch checks its prepared catalog before any request. Changing them invalidates the comparison. Keep the snapshot to reproduce a report. The private journal uses exclusive writes and paired seals. It records counts and verdicts without questions, answers, document bodies or credentials.

A failed request stops the batch. Once a chat reserves a model request, a subsequent live command skips that chat, even after an interruption. A missing usage receipt is reported as unmetered. Do not interpret the remaining token sum as total spend. If the first opening fails validation **before reservation**, rerun the same live command with the same journal. The first verdict stays recorded alongside the count of later openings. A guard refusal before the opening records no observation.

## What varies

| Situation                                   | What the second chat should see before using tools                  |
| ------------------------------------------- | ------------------------------------------------------------------- |
| Identifier or paraphrase                    | One matching original                                               |
| Pair or triple                              | All two or three originals, with the requested answer order changed |
| Replacement or correction                   | No packet after an in-place update or a newer, separate amendment   |
| Deletion                                    | No packet and no surviving support for the old answer               |
| Nearby question or transposed ticket digits | No packet from the similar but distinct request                     |
| Unknown                                     | One matching original which lacks the requested detail              |

The harness pushes records through the gateway, checks the source's document count and ingest version, and waits for the search index to match every current document hash. It verifies retained IDs across changes. The clock uses UTC. Maintenance stays parked. Both arms require an empty `knowledge_nodes` table and an exact inventory of the expected originals, including their content, source, title and timestamps. The harness checks after ingestion, before the scored chat and after it. An unexpected overview, wiki page, generated projection or indexed warm transcript invalidates the run. There is no history resume or answer injection. Gateway-generated document IDs vary across arms.

## Reading the report

- `openings.firstDispatch` counts the first observed packet for every assignment, including those outside completed pairs. `ready` means the exact expected set, including an empty set where no original should appear. `missing` and `unexpected` distinguish an absent packet from an unwanted one. `mismatch` means a different nonempty set. `invalid` covers malformed, duplicate, stale and unverified packets. `unobserved` means no opening has been inspected. `restarts` counts subsequent openings.
- `packetMatch` compares the reserved chat’s opening with the expected set and remains visible on failed and interrupted calls. It is null before reservation. Every packet is bound to current document ID, title, creation time and entire body. The JSON array may hold at most three originals in 1,500 characters. Packet and tool body bytes report actual visible text. Previews and navigation links cannot establish an original read.
- `firstAction`, `firstRetrieval` and `retrievals` distinguish an immediate annotation or answer from looking something up. The first retrieval uses a one-based tool index or null. All tools except annotation count as retrieval. An opening can save a fetch. The required independent search before citing it still counts as a retrieval.
- `firstAnnotation` uses the same tool index. `attempts` classifies proposed quotes against bodies already delivered. It distinguishes unknown IDs, unread bodies, absent quotes, nonliteral text, a quote from a different body, a literal quote from an irrelevant source, and one missing the required phrase. When the gateway shows only a citation count, every attempt contributes to `redacted` and `requested`. The result still needs a checked quote for each one. Older redacted batches with no count contribute one attempt. `annotationErrors` counts item errors using a fixed list of codes. These diagnostics leave `success` unchanged.
- `missingValues` and `unexpectedValues` compare the requested and returned codes with duplicate counts preserved. `correctSetWrongOrder` flags a pure ordering error. None of these fields store the model's text.
- `correct` requires the requested codes in order, ignoring letter case and comma spacing, or `UNKNOWN`. Each supported code also needs a matching accepted citation on its current original. The final quote accepted by the gateway must be a literal span visible **before** annotation and include the defining phrase. The gateway can restore original whitespace when the submitted quote has a unique match. Earlier searches, later reads, rejected citations and wrong-twin quotes cannot establish support. The owner stream must confirm the annotation batch, citation events, panel and terminal answer.
- `success` requires correctness and complete citations. Correct abstentions require no attempted citations and are reported separately. `grounded` and `zeroRetrievalGrounded` count only known answers. An abstention alone cannot prove an exhaustive search.
- `groundedAtOpen` counts successful, fully cited answers for which every required original was already present in full before the first tool. `oneSearchFromOpening` also requires a single successful search as the first and only retrieval. It measures a saved fetch, without assuming the model knew the answer before searching.
- `firstPassSuccess` requires a successful answer with exactly one opening and the expected packet. `firstPassOneSearchFromOpening` adds those conditions to `oneSearchFromOpening`. Keep `firstPassZeroRetrievalGrounded` for comparison with older policies that allowed immediate citations. A recovered answer can still earn ordinary `success`.
- Arm totals include only pairs with both sides reserved. Failed and interrupted chats stay in the denominator. Retrieval counts cover completed chats. Input totals include cached and uncached tokens across metered requests, including failures. Each chat reports both separately alongside output. Wall time includes transport and guard checks. Warm-up cost is scripted and excluded.

This is a narrow test of same-day repeated questions about tiny records. The keyed phrases and constrained answers do not measure general conversational quality, long-term recall or the accuracy of a full life overview.
