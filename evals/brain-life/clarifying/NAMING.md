# Can a short name carry its own citation?

In the [draft experiment](DRAFT.md), eight opening replies declined
before any lookup. Three questions revealed the answer through the proof
under a name. A follow-up sometimes led to a second choice even after the
owner had settled the first one.

This trial changes the response options as the conversation progresses.
All of these tasks require personal records. With that assumption, the
first round of **each** user request offers only the actual lookup tools.
The agent can then look again, state that information is missing, give
supported sentences or request a choice. It must apply all of the
owner's selectors to the records first. A choice's exact quotation doubles
as its label. The ordinary gateway must accept that quotation before
the option can be posted. Direct answers use the same proof and delivery
mechanism as the previous study. Inside the final two rounds the existing
fallback still applies. A valid quotation may reveal an answer or fail to
make sense as a name. The review checks both.

[Agentic Abstention](https://arxiv.org/abs/2606.28733) motivates measuring
when an agent declines. [Clarification timing](https://arxiv.org/abs/2612.41080)
motivates keeping the total opportunity to search fixed.
[ReferClaw](https://arxiv.org/abs/2611.07683) motivates evaluating whether
the answer respects the resolved intent. [Discriminative clarification](https://arxiv.org/abs/2008.07559)
motivates choosing short distinctions. This local procedure changes
instructions, response options and timing together. Requiring a lookup
would be wasteful for many ordinary requests, including questions the
agent can already answer from current context.

## Before running

Use the same 16 development stories, preserved follow-up selection,
grading and thresholds as the [previous trial](DRAFT.md#decision-before-running).
Require at least three more clean questions, at least two more with full
support, more fully supported pairs, at most one lost direct answer and
two lost follow-ups, complete usage and at most 20% added total tokens.
Keep failures in the denominator. Score fresh runs for both readers.
Reverse their order to Names, Cards, Cards, Names with eight stories
per block. If this passes, keep the [new story criteria](README.md#scoring)
and run both branches of the 24 reserved stories, Cards first and
last. The new stories cannot return to the reserved pool once used.

Use the [same manual commands](DRAFT.md#run-manually), substituting
`names` for `draft`, reversing the block order as above and using
`assign-names` and `key-names`. Keep the final directories in Cards,
Names order for both commands. Only model judgments count toward usage.
An automatic continuation still consumes a turn and requires its own
guard and confirmation.

## Result

All 64 turns arrived. Two independent model reviewers agreed on
62 turns. A third adjudicated two. The supported totals require correct
answers and enough quoted evidence, including support for each label
when asking a question.

| Measure                                                |     Cards |     Names |
| ------------------------------------------------------ | --------: | --------: |
| Clean question of 10                                   |         0 |         1 |
| Clean and supported                                    |         0 |         1 |
| Both answers given instead of waiting for a choice     |         7 |         5 |
| Correct direct answer of 6                             |         6 |         6 |
| Supported direct answer                                |         3 |         3 |
| Correct follow-up of 16                                |        14 |        15 |
| Supported follow-up using current and earlier excerpts |         7 |        11 |
| Supported follow-up using only this turn’s excerpts    |         3 |        10 |
| Both turns correct and supported of 16                 |         3 |         3 |
| Model requests                                         |        65 |        75 |
| Tool calls                                             |        55 |        74 |
| Uncached input tokens                                  | 1,389,493 | 1,866,218 |
| Cached input tokens                                    |   461,696 |   295,296 |
| Generated tokens                                       |     8,924 |    11,704 |
| Total tokens                                           | 1,860,113 | 2,173,218 |

Even a useful side-by-side comparison can give away a result the owner
has not selected. The test explicitly calls for a question in those
ten cases. It reports comparisons separately. The intervention improved
support in follow-ups at the cost of 16.8% more tokens. Clean questions
and complete conversations missed the target. These are familiar cases.
We did not run the reserved stories or change interactive chat.
