// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { evidencePairs, titledEvidencePairs } from "./evidence-pairs.js";

function item(id: string, title: string, content = "") {
  return { id, title, content };
}

const originals = [
  item("a", "tessera finch | kiln demonstration", "Bring the spare crucible to the gallery."),
  item("b", "Firing schedule", "The crucible for tessera finch must cool overnight."),
  item("c", "Volunteers", "Print admission badges for TESSERA  FINCH ahead of doors opening."),
  item("d", "Cycling", "Check the brakes before departure."),
] as const;

it("compares direct title-to-body matches even when the phrase occurs in three of four originals", () => {
  const expected = [
    ["a", "b"],
    ["a", "c"],
  ];
  expect(titledEvidencePairs(originals)).toEqual(expected);
  expect(evidencePairs(originals)).toEqual(expected);
  expect(evidencePairs(originals, new Set(["c"]))).toEqual([["a", "c"]]);
  expect(evidencePairs(originals, new Set(["d"]))).toEqual([]);
  expect(titledEvidencePairs([...originals].reverse())).toEqual(expected);
});

it("permits a single corroborated pair only when requested and independently tied by context", () => {
  const single = { minimumBodies: 1 } as const;
  expect(titledEvidencePairs(originals.slice(0, 2))).toEqual([]);
  expect(titledEvidencePairs(originals.slice(0, 2), single)).toEqual([["a", "b"]]);
  expect(titledEvidencePairs([originals[0], originals[2]], single)).toEqual([]);
  expect(titledEvidencePairs([originals[0], originals[1], originals[2]], single)).toEqual([
    ["a", "b"],
  ]);
  expect(
    titledEvidencePairs(
      [
        item("a", "monthly activity digest", "monthly activity digest from the warehouse."),
        item("b", "Alerts", "New monthly activity digest ready in the portal."),
      ],
      single,
    ),
  ).toEqual([]);
  expect(
    titledEvidencePairs(
      [
        { ...originals[0], title: originals[0].title + " TE-501" },
        { ...originals[1], title: originals[1].title + " TE-502" },
      ],
      single,
    ),
  ).toEqual([]);
});

it.each([
  "Tessera with Finch",
  "Tessera red Finch",
  "Tessera. Finch",
  "finch tessera",
  "Tessera\nFinch",
  "tessera finches",
])("requires exact adjacency even when a word would be filtered out (%s)", (spelling) => {
  const [title, first, other, extra] = originals;
  expect(
    titledEvidencePairs([
      title,
      first,
      { ...other, content: `Color the tickets for ${spelling}.` },
      extra,
    ]),
  ).toEqual([]);
});

it("does not count copies, signatures, conflicting codes or template series as corroborating bodies", () => {
  const [title, first, other, extra] = originals;
  for (const candidate of [
    first,
    { ...first, id: "copy" },
    { ...other, id: first.id },
    item("copy", "Forward", "The crucible for tessera finch must cool overnight!"),
    item("sign", "Tickets", "Complete the inventory.\n\ntessera finch"),
    item("greeting", "Meals", "Lunch is nearly ready.\n\nRegards, tessera finch"),
    item("header", "tessera finch | access", "Send entrance cards for tessera finch today."),
  ])
    expect(titledEvidencePairs([title, first, candidate, extra])).toEqual([]);
  expect(
    titledEvidencePairs([
      { ...title, title: title.title + " TE-501" },
      { ...first, title: first.title + " TE-502" },
      other,
      extra,
    ]),
  ).toEqual([]);
  expect(
    titledEvidencePairs([
      ...originals,
      ...Array.from({ length: 10 }, (_, i) =>
        item(`notice-${i}`, "Notification", `New activity for tessera finch, check release ${i}.`),
      ),
    ]),
  ).toEqual([]);
});

it("reads only the declared slices, including in the two-original path", () => {
  const [title, first] = originals;
  const single = { minimumBodies: 1 } as const;
  expect(
    titledEvidencePairs([{ ...title, title: " ".repeat(160) + title.title }, first], single),
  ).toEqual([]);
  expect(
    titledEvidencePairs([title, { ...first, content: " ".repeat(800) + first.content }], single),
  ).toEqual([]);
  const padding = Array.from({ length: 15 }, (_, i) => item(`x${i}`, "Notice"));
  expect(titledEvidencePairs([title, ...padding, first], single)).toEqual([]);
});

it("deduplicates overlapping fragments and bounds the number of suggestions per record", () => {
  const topics = [
    ["cobalt wren workshop", "latch", "repaint"],
    ["quartz spoon", "glaze", "display"],
    ["jasper harp", "bracket", "amplification"],
    ["auburn loom", "cotton", "sample"],
  ] as const;
  const heading = item(
    "anchor",
    topics.map(([name]) => name).join(" | "),
    topics.map(([, cue]) => cue).join(" "),
  );
  const bodies = topics.map(([name, cue, task], i) =>
    item(String(i), "Materials", `Using the ${cue} for ${name} will require ${task}.`),
  );
  expect(titledEvidencePairs([heading, ...bodies], { minimumBodies: 1 })).toEqual([
    ["anchor", "0"],
    ["anchor", "1"],
    ["anchor", "2"],
  ]);
});

it.each(["monthly digest", "maya reeves", "booking confirmation"])(
  "a generic heading or identity alone cannot link independent contexts (%s)",
  (phrase) => {
    const rows = [
      item("a", phrase, "Draft the survey introduction."),
      item("b", "Shipping", `Collect the package for ${phrase}.`),
      item("c", "Design", `New colors from ${phrase} are online.`),
      item("d", "Trip", "Pack an umbrella."),
    ];
    expect(titledEvidencePairs(rows)).toEqual([]);
    expect(evidencePairs(rows)).toEqual([]);
  },
);
it("compares distinctive cross-source pairs without treating a shared umbrella as an identity", () => {
  const rows = [
    item("q", "kiln ticket MK-018", "The mercury kiln arrived with a split wall"),
    item("a", "Revised quote", "MK018 quoted again"),
    item("b", "kiln ticket MK-019", "The mercury kiln arrived with a split wall"),
    item("p", "satellite relay", "the support mast buckled"),
    item("c", "Inspection", "satellite relay replaced"),
    item("d", "satellite transit", "transit approved"),
  ];
  expect(evidencePairs(rows)).toEqual([
    ["q", "a"],
    ["p", "c"],
  ]);
  expect(evidencePairs(rows, new Set(["a"]))).toEqual([["q", "a"]]);
});
it("stops duplicate text, tiny clues and high frequency terms from flooding the window", () => {
  const rows = Array.from({ length: 48 }, (_, i) =>
    item(String(i), "Monthly changes", "Read the latest report here."),
  );
  expect(evidencePairs(rows)).toEqual([]);
  const crowded = rows.map((r) => ({ ...r, title: "Confirmation MN-160" }));
  const hits = evidencePairs(crowded);
  expect(hits.length).toBe(8);
  for (const id of hits.flat()) {
    expect(Number(id)).toBeLessThan(16);
    expect(hits.flat().filter((x) => x === id).length).toBeLessThanOrEqual(3);
  }
  expect(
    evidencePairs([item("q", "one", "x".repeat(804) + " ID-205"), item("a", "ID-205")]),
  ).toEqual([]);
});
