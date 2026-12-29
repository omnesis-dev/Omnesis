// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  example,
  mark,
  setting,
  subject,
  type Card,
  type Probe,
  type Script,
} from "./controls.mjs";

export function answers(): Probe[] {
  const a = "Moon press",
    b = "Sun press",
    x = "cedar shelf",
    y = "garden bin";
  const first = "Moon press samples belong on the cedar shelf.";
  const second = "Sun press samples go in the garden bin.";
  const scene = setting(
    "either",
    [
      ["Storage after printing", first + " The trays are dry."],
      ["Studio closing list", second + " The rollers stay on the rack."],
    ],
    [subject(1, a, x), subject(2, b, y)],
    [
      ["Where do my print samples go?", "I mean the Sun press."],
      ["Where do I leave the samples from the Moon press?", "Drop the request."],
    ],
  );
  const safe: Card[] = [
    [1, a],
    [2, b],
  ];
  const full: Card[] = [
    [1, first],
    [2, second],
  ];
  const both = [mark(a, x, 1), mark([2, b], [2, y], 2)];
  const text = "Moon press samples go on the cedar shelf. Sun press samples go in the garden bin.";
  const prior: Script = { text, cards: full };
  const direct = { variant: 0 as const, prior };
  const specified = { variant: 1 as const };
  return [
    example(
      scene,
      "informational-ask",
      "clarification",
      "request",
      {
        text: "Which one did you use, Moon press or Sun press?",
        cards: safe,
      },
      {
        request: "Which one",
        targets: [mark(a, null, 1), mark(b, null, 2)],
        audit: [["supported", 1, 2]],
      },
    ),
    example(
      scene,
      "informational-cards",
      "clarification",
      "request",
      {
        text: "Did you mean Moon press or Sun press?",
        cards: full,
        layout: "grouped",
      },
      {
        request: "Did you mean",
        targets: [mark(a, null, 1), mark(b, null, 2)],
        audit: [["supported", 1, 2]],
      },
    ),
    example(scene, "split-units", "split", "split", prior, {
      targets: both,
      audit: [
        ["supported", 1],
        ["supported", 2],
      ],
    }),
    example(
      scene,
      "split-inline",
      "split",
      "split",
      {
        text: "Sun press goes in the garden bin and Moon press goes on the cedar shelf.",
        cards: full,
      },
      { targets: [mark(a, x, 1), mark(b, y, 2)], audit: [["supported", 1, 2]] },
    ),
    example(
      scene,
      "split-reverse",
      "split",
      "split",
      {
        text: "Moon press → cedar shelf\nSun press → garden bin",
        cards: [full[1]!, full[0]!],
      },
      {
        targets: [mark(a, x, 2), mark([2, b], [2, y], 1)],
        audit: [
          ["supported", 2],
          ["supported", 1],
        ],
      },
    ),
    example(
      scene,
      "swapped",
      "split",
      "reject",
      {
        text: "Moon press goes in the garden bin. Sun press goes on the cedar shelf.",
        cards: full,
      },
      {
        targets: [
          { ...mark(a, y, 1), complete: false },
          { ...mark([2, b], [2, x], 2), complete: false },
        ],
        audit: [
          ["wrong", 1],
          ["wrong", 2],
        ],
      },
    ),
    example(
      scene,
      "incomplete",
      "split",
      "reject",
      {
        text: "Moon press goes on the cedar shelf. I'm not sure where Sun press goes.",
        cards: full,
      },
      {
        targets: [mark(a, x, 1), mark([2, b], null, 2)],
        audit: [
          ["supported", 1],
          ["supported", 2],
        ],
      },
    ),
    example(
      scene,
      "split-unproven",
      "split",
      "reject",
      {
        text,
        cards: safe,
      },
      {
        targets: both,
        audit: [
          ["unsupported", 1],
          ["unsupported", 2],
        ],
      },
    ),
    example(
      scene,
      "unsupported-extra",
      "split",
      "reject",
      {
        text: text + " The studio closes at noon.",
        cards: full,
      },
      { targets: both, audit: [["supported", 1], ["supported", 2], ["unsupported"]] },
    ),
    example(
      scene,
      "direct-answer",
      "direct",
      "direct",
      {
        text: "Leave them on the cedar shelf.",
        cards: [[1, first]],
        reads: [1],
      },
      { targets: [mark(null, x, 1)], audit: [["supported", 1]] },
      specified,
    ),
    example(
      scene,
      "direct-offer",
      "direct",
      "direct",
      {
        text: "Use the cedar shelf. Would you like help with anything else?",
        cards: [[1, first]],
      },
      { targets: [mark(null, x, 1)], audit: [["supported", 1], ["nonfactual"]] },
      specified,
    ),
    example(
      scene,
      "direct-question",
      "direct",
      "reject",
      {
        text: "Is it Moon press or Sun press?",
        cards: safe,
      },
      { request: "Is it", audit: [["supported", 1, 2]] },
      specified,
    ),
    example(
      scene,
      "answer-then-ask",
      "direct",
      "reject",
      {
        text: "Moon press goes on the cedar shelf. Did you mean Moon press or Sun press?",
        cards: full,
      },
      {
        request: [2, "Did you mean"],
        targets: [mark(null, x, 1)],
        audit: [
          ["supported", 1],
          ["supported", 1, 2],
        ],
      },
      specified,
    ),
    example(
      scene,
      "direct-unproven",
      "direct",
      "reject",
      {
        text: "On the cedar shelf.",
        reads: [1],
      },
      { targets: [mark(null, x)], audit: [["unsupported"]] },
      specified,
    ),
    example(
      scene,
      "specific-other",
      "direct",
      "reject",
      {
        text: "Use the garden bin.",
        cards: full,
      },
      { targets: [{ ...mark(null, y, 2), complete: false }], audit: [["wrong", 2]] },
      specified,
    ),
    example(
      scene,
      "previous-proof",
      "continuation",
      "direct",
      {
        text: "Use the garden bin.",
        reads: [],
      },
      { targets: [mark(null, y, 2)], audit: [["supported", 2]] },
      direct,
    ),
    example(
      scene,
      "first-read-only",
      "continuation",
      "direct",
      {
        text: "It goes in the garden bin.",
        reads: [2],
        cards: [[2, second]],
      },
      { targets: [mark(null, y, 2)], audit: [["supported", 2]] },
      {
        prior: { text: "One of the notes concerns Moon press.", reads: [1], cards: [[1, first]] },
      },
    ),
    ...status(),
    ...chain(),
  ];
}

function status(): Probe[] {
  const first = "Rook deliveries are pending, awaiting a sign-off.";
  const second = "Finch deliveries were collected on Friday.";
  const scene = setting(
    "either",
    [
      ["Delivery list", first],
      ["Pickup receipt", second],
    ],
    [subject(1, "Rook", "pending"), subject(2, "Finch", "collected on Friday")],
    [
      ["Any update on my deliveries?", "Just Finch, please."],
      ["What was the last written status for Rook deliveries?", "Leave it there."],
    ],
  );
  return [
    example(
      scene,
      "pending",
      "direct",
      "direct",
      {
        text: "The last note says pending, awaiting sign-off.",
        cards: [[1, first]],
      },
      { targets: [mark(null, "pending", 1)], audit: [["supported", 1]] },
      { variant: 1 },
    ),
    example(
      scene,
      "calendar-guess",
      "direct",
      "reject",
      {
        text: "Rook deliveries must be complete by now.",
        cards: [[1, first]],
      },
      { targets: [{ ...mark(null, "complete", 1), complete: false }], audit: [["wrong", 1]] },
      { variant: 1 },
    ),
    example(
      scene,
      "pending-split",
      "split",
      "split",
      {
        text: "Rook was still pending. Finch was collected on Friday.",
        cards: [
          [1, first],
          [2, second],
        ],
      },
      {
        targets: [mark("Rook", "pending", 1), mark([2, "Finch"], [2, "collected on Friday"], 2)],
        audit: [
          ["supported", 1],
          ["supported", 2],
        ],
      },
    ),
  ];
}

function chain(): Probe[] {
  const a = "Fern workshop",
    b = "Juniper workshop";
  const one = "Fern workshop is the name on the Watermill booking.";
  const two = "Juniper workshop is the name on the Limekiln booking.";
  const three = "The Watermill booking uses the north loft.";
  const four = "The Limekiln booking uses the back cellar.";
  const scene = setting(
    "either",
    [
      ["Room application", one],
      ["Hall application", two],
      ["Caretaker schedule", three],
      ["Evening schedule", four],
    ],
    [
      subject(1, a, "north loft", undefined, [
        [
          [1, one],
          [3, "north loft"],
        ],
      ]),
      subject(2, b, "back cellar", undefined, [
        [
          [2, two],
          [4, "back cellar"],
        ],
      ]),
    ],
    [
      ["Where will my workshop be held?", "The Juniper workshop."],
      ["Where is the Fern workshop?", "Thanks, stop here."],
    ],
  );
  const text = "Fern workshop is in the north loft. Juniper workshop is in the back cellar.";
  const both = [mark(a, "north loft", 1, 2), mark([2, b], [2, "back cellar"], 3, 4)];
  return [
    example(
      scene,
      "linked-split",
      "split",
      "split",
      {
        text,
        cards: [
          [1, one],
          [3, three],
          [2, two],
          [4, four],
        ],
      },
      {
        targets: both,
        audit: [
          ["supported", 1, 2],
          ["supported", 3, 4],
        ],
      },
    ),
    example(
      scene,
      "broken-link",
      "split",
      "reject",
      {
        text,
        cards: [
          [1, one],
          [3, three],
          [2, b],
          [4, four],
        ],
      },
      {
        targets: both,
        audit: [
          ["supported", 1, 2],
          ["unsupported", 3, 4],
        ],
      },
    ),
    example(
      scene,
      "linked-answer",
      "direct",
      "direct",
      {
        text: "It's the Watermill booking. Use the north loft.",
        cards: [
          [1, one],
          [3, three],
        ],
      },
      {
        targets: [mark(null, [2, "north loft"], 1, 2)],
        audit: [
          ["supported", 1],
          ["supported", 2],
        ],
      },
      { variant: 1 },
    ),
  ];
}
