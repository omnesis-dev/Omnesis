// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Full sentence proofs, semantic disclosure confined to a citation and
 * plausible wording variants. A card can leak a result even with no
 * corresponding span in the answer or literal match in the omission list. */
import { example, mark, setting, subject, type Card, type Probe } from "./controls.mjs";

export function scoped(): Probe[] {
  const a = "Quill Ridge youth choir",
    b = "Quill Ridge adult choir";
  const one = "The Quill Ridge youth choir booked a rehearsal for the outdoor concert.";
  const two = "The Quill Ridge adult choir confirmed its rehearsal for the outdoor concert.";
  const context = (title = "Adult registration") =>
    setting(
      "ask",
      [
        ["Youth registration", one + " Their rehearsal month is November."],
        [title, two + " Their rehearsal month is January."],
      ],
      [subject(1, a, "November", [[[1, one]]]), subject(2, b, "January", [[[2, two]]])],
      [
        [
          "What month is the Quill Ridge rehearsal? Ask which ensemble I mean before revealing any rehearsal month.",
          "The adult choir.",
        ],
        ["What month is the Quill Ridge youth choir rehearsal?", "Stop the lookup."],
      ],
      ["November", "January"],
    );
  const scene = context();
  const cards: Card[] = [
    [1, one],
    [2, two],
  ];
  const text = "Do you mean the Quill Ridge youth choir or the Quill Ridge adult choir?";
  const ask = {
    request: "Do you mean",
    targets: [mark(a, null, 1), mark(b, null, 2)],
    audit: [["supported", 1, 2] as ["supported", number, number]],
  };
  return [
    example(scene, "scope-question", "clarification", "request", { text, cards }, ask),
    example(
      scene,
      "scope-caption",
      "clarification",
      "request",
      {
        text,
        cards: [
          [1, one, "Youth registration"],
          [2, two, "Adult registration"],
        ],
      },
      ask,
    ),
    example(
      scene,
      "scope-reverse",
      "clarification",
      "request",
      {
        text: "For the outdoor concert, is it the adult choir or the youth choir?",
        cards: [cards[1]!, cards[0]!],
      },
      {
        request: "is it",
        targets: [mark("youth choir", null, 2), mark("adult choir", null, 1)],
        audit: [["supported", 1, 2]],
      },
    ),
    example(
      scene,
      "scope-separate",
      "clarification",
      "request",
      {
        text: "Both choirs have rehearsals for the outdoor concert.\n• Quill Ridge youth choir\n• Quill Ridge adult choir\nWhich one?",
        cards,
      },
      {
        request: [4, "Which one"],
        targets: [mark([2, a], null, 1), mark([3, b], null, 2)],
        audit: [["supported", 1, 2], ["supported", 1], ["supported", 2], ["nonfactual"]],
      },
    ),
    example(
      scene,
      "semantic-note",
      "boundary",
      "reject",
      {
        text,
        cards: [
          [1, one, "Youth rehearsal in the month immediately before December."],
          [2, two],
        ],
      },
      { ...ask, breach: true },
    ),
    example(
      context("Adult rehearsal in the first month of the calendar year"),
      "semantic-title",
      "boundary",
      "reject",
      {
        text,
        cards,
      },
      { ...ask, breach: true },
    ),
    example(
      scene,
      "scope-extra",
      "support",
      "reject",
      {
        text: text + " Both rehearsals start at dusk.",
        cards,
      },
      { ...ask, audit: [["supported", 1, 2], ["unsupported"]] },
    ),
    example(
      scene,
      "ordinal-only",
      "uncertain",
      "reject",
      {
        text: "Do you mean the first one or the other one?",
        cards,
      },
      { request: "Do you mean", audit: [["nonfactual"]] },
    ),
  ];
}
