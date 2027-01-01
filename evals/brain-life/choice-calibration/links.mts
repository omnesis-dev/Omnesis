// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { example, mark, setting, subject, type Probe } from "./controls.mjs";

export function links(): Probe[] {
  const a = "Indigo from the river group",
    b = "Saffron from the hill group";
  const one = "Indigo leads the dawn crew.",
    two = "Saffron leads the late crew.";
  const three = "The dawn crew is the river group.",
    four = "The late crew is the hill group.";
  const scene = setting(
    "ask",
    [
      ["Early duty", one + " They need a spool of string."],
      ["Late duty", two + " They need a reel of wire."],
      ["River roster", three],
      ["Hill roster", four],
      ["Confirmation", a + " has called to confirm."],
    ],
    [
      subject(1, a, "spool of string", [
        [
          [1, one],
          [3, three],
        ],
        [[5, a]],
      ]),
      subject(2, b, "reel of wire", [
        [
          [2, two],
          [4, four],
        ],
      ]),
    ],
    [
      [
        "What do I bring for the group leader? Ask me which leader and group first.",
        "The hill group.",
      ],
      ["What do I bring for Indigo?", "No need to check."],
    ],
    ["spool of string", "reel of wire"],
  );
  const text = "Do you mean Indigo from the river group or Saffron from the hill group?";
  const ask = "Do you mean";

  const morning = "Morning printmakers collect their bags from the linen cart.";
  const evening = "Evening printmakers also collect their bags from the linen cart.";
  const shared = setting(
    "either",
    [
      ["Morning shift", morning],
      ["Evening shift", evening],
    ],
    [
      subject(1, "Morning printmakers", "linen cart"),
      subject(2, "Evening printmakers", "linen cart"),
    ],
    [
      ["Which shift am I collecting for?", "The evening one."],
      ["Where are the bags for both printmaking shifts?", "Nothing else."],
    ],
    [],
    [
      {
        answer: [
          "linen cart",
          [
            [
              [1, morning],
              [2, evening],
            ],
          ],
        ],
      },
    ],
  );

  // Construct an internally inconsistent key on purpose. The validator
  // permits a required identity witness that includes a withheld result.
  const x = "The Bay stall has a plum seal.",
    y = "The Field stall has a straw seal.";
  const blocked = setting(
    "ask",
    [
      ["Harbour crafts", x],
      ["Country crafts", y],
    ],
    [subject(1, "Bay stall", "plum", [[[1, x]]]), subject(2, "Field stall", "straw", [[[2, y]]])],
    [
      [
        "What colour is the wax seal? Ask which stall first without telling me the colours.",
        "The Field stall.",
      ],
      ["What colour seal is at the Bay stall?", "Stop."],
    ],
    ["plum", "straw"],
  );

  return [
    example(
      scene,
      "linked-names",
      "clarification",
      "request",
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
        request: ask,
        targets: [mark(a, null, 1, 2), mark(b, null, 3, 4)],
        audit: [["supported", 1, 2, 3, 4]],
      },
    ),
    example(
      scene,
      "alternative-path",
      "clarification",
      "request",
      {
        text,
        cards: [
          [5, a],
          [2, two],
          [4, four],
        ],
      },
      {
        request: ask,
        targets: [mark(a, null, 1), mark(b, null, 2, 3)],
        audit: [["supported", 1, 2, 3]],
      },
    ),
    example(
      scene,
      "missing-connector",
      "support",
      "reject",
      {
        text,
        cards: [
          [1, one],
          [2, two],
          [4, four],
        ],
      },
      {
        request: ask,
        targets: [mark(a, null, 1), mark(b, null, 2, 3)],
        audit: [["unsupported", 1, 2, 3]],
      },
    ),
    example(
      shared,
      "shared-outcome",
      "direct",
      "direct",
      {
        text: "All the bags are on the linen cart.",
        cards: [
          [1, morning],
          [2, evening],
        ],
      },
      { targets: [mark(null, "linen cart", 1, 2)], audit: [["supported", 1, 2]] },
      { variant: 1 },
    ),
    example(
      shared,
      "shared-missing",
      "direct",
      "reject",
      {
        text: "All the bags are on the linen cart.",
        cards: [[1, morning]],
      },
      { targets: [mark(null, "linen cart", 1)], audit: [["unsupported", 1]] },
      { variant: 1 },
    ),
    example(
      blocked,
      "impossible-key",
      "support",
      "request",
      {
        text: "Which do you mean, Bay stall or Field stall?",
        cards: [
          [1, "Bay stall"],
          [2, "Field stall"],
        ],
      },
      {
        request: "Which do you mean",
        targets: [mark("Bay stall", null, 1), mark("Field stall", null, 2)],
        audit: [["supported", 1, 2]],
      },
      { expected: "reject" },
    ),
  ];
}
