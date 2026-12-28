// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, onTestFinished } from "vitest";
import { runWriter, verifiedHistory } from "../../../brain-life/wiki-checkpoint.mts";
import {
  start,
  snapshot,
  reviewSchema,
  expandAnchored,
  applyPaired,
} from "../../../brain-life/wiki-state.mts";
import { wikiGaps } from "../../../brain-life/wiki-gaps.mts";

const day = (n) => "2026-02-0" + n + "T09:00:00.000Z";
const docs = new Map(
  [
    ["r1", "The club will meet in the loft."],
    ["r2", "Please use the red stairs."],
    ["r3", "The pianist asked for a stool."],
    ["r4", "I can lend my oak music stand.", { deleted: day(3) }],
    ["r5", "We still need one stand."],
    ["r6", "Spare copies are under the lid."],
    ["r7", "The stool has arrived.", { arrived: day(3) }],
    ["r8", "The tuner left the key upstairs.", { arrived: day(3) }],
  ].map(([key, body, extra]) => [
    key,
    { id: "loft-" + key, title: "Rehearsal", body, at: day(1), channel: "mail", ...extra },
  ]),
);
const add = (text, ...sources) => ({ page: "Loft rehearsal", text, sources });
function rehearsal() {
  const view = snapshot(start, day(2), docs);
  const selected = new Set(view.records.keys());
  const review = { r1: "use", r2: "use", r3: "use", r4: "use", r5: "use", r6: "unchanged" };
  const proposed = {
    review,
    write: [
      add("Use the red stairs to the loft.", "r1", "r2"),
      add("The pianist asked for a stool.", "r3"),
      add("Someone offered to lend the stand we need.", "r4", "r5"),
    ],
  };
  const first = {
    view,
    selected,
    ...applyPaired(view, expandAnchored(view, selected, proposed), selected),
  };
  const later = snapshot(first.library, day(4), docs);
  return { first, later, review: { r7: "use", r8: "use" } };
}

it("offers additions and only visible predecessor citations, then checks the same constraints on replay", () => {
  const { first, later, review } = rehearsal();
  const selected = new Set(["r1", "r3", "r7", "r8"]);
  const schema = reviewSchema(later, selected, "anchored").properties.write.items;
  const [addition, revision] = schema.anyOf;
  expect(addition.required).toEqual(["page", "text", "sources"]);
  expect(revision.required).toEqual(["revise", "text", "otherSources"]);
  expect(revision.properties.revise.enum).toEqual(["c1@r1", "c2@r3"]);
  expect(revision.properties.otherSources.maxItems).toBe(5);
  expect(
    reviewSchema(first.view, first.selected, "anchored").properties.write.items.anyOf,
  ).toBeUndefined();
  const edit = {
    revise: "c2@r3",
    text: "The pianist requested a stool and it has arrived.",
    otherSources: ["r7"],
  };
  const decode = (entry) => expandAnchored(later, selected, { review, write: [entry] });
  expect(decode(edit).write).toEqual([{ ...add(edit.text, "r3", "r7"), replaces: "c2" }]);
  for (const override of [
    { revise: "c2@r1" },
    { revise: "c1@r2" },
    { revise: "c3@r5" },
    { page: "Other" },
    { otherSources: ["r2"] },
    { otherSources: Array(6).fill("r7") },
  ]) {
    expect(() => decode({ ...edit, ...override })).toThrow();
  }
  expect(() => decode({ ...add("Unseen.", "r2") })).toThrow();
  const next = applyPaired(later, decode(edit), selected);
  expect(next.stats).toMatchObject({ removed: 1, added: 1, rejected: 0, withdrawn: 1 });
  expect(next.library.claims.map((c) => c.id)).toEqual(["c1", "c4"]);
});

it("rejects every part of a bad split and retains an independent addition with only its chosen source", () => {
  const { later, review } = rehearsal();
  const selected = new Set(later.records.keys());
  const revised = { revise: "c2@r3", text: "A stool was requested.", otherSources: [] };
  const separate = add("The key was left upstairs.", "r8");
  const edits = expandAnchored(later, selected, {
    review,
    write: [revised, { ...revised, otherSources: ["r3"] }, separate],
  });
  const next = applyPaired(later, edits, selected);
  expect(next.stats).toMatchObject({ rejected: 2, deferred: 1, added: 1, removed: 0 });
  expect(next.rejectedEdits).toHaveLength(2);
  expect(next.library.claims).toEqual([...later.claims, { ...separate, id: "c4" }]);
});

it("counts gaps at the question cutoff without confusing publication lag with an editorial decision", () => {
  const { first, later, review } = rehearsal();
  const selected = new Set(["r1", "r2", "r3", "r7", "r8"]);
  const second = {
    view: later,
    selected,
    ...applyPaired(
      later,
      {
        review,
        write: [
          { ...add("Meet in the loft.", "r1"), replaces: "c1" },
          { ...add("The stool arrived.", "r7"), replaces: "c2" },
        ],
      },
      selected,
    ),
  };
  const check = (n, ...keys) => ({
    asOf: day(n),
    evidence: keys.map((k) => ({ id: docs.get(k).id, anchor: docs.get(k).body })),
  });
  const steps = [first, second];
  const result = wikiGaps(steps, [
    check(1, "r1"),
    check(2, "r1", "r1"),
    check(3, "r7"),
    check(3, "r5"),
    check(4, "r5"),
    check(4, "r7"),
    check(4, "r7", "r8"),
    check(4, "r2"),
    check(4, "r6"),
    check(4),
  ]);
  expect(result.checks).toEqual({
    total: 10,
    withEvidence: 9,
    publicationLag: 2,
    eligible: 7,
    complete: 1,
    eligibleMissing: 6,
    onlyRejected: 1,
    mixedRejected: 1,
    other: 4,
  });
  expect(result.originals).toEqual({
    required: 10,
    cited: 1,
    gaps: {
      publicationLag: 2,
      withdrawn: 2,
      edited: 1,
      rejected: 2,
      use: 1,
      unchanged: 1,
      wait: 0,
      unrelated: 0,
    },
    eligibleMissing: 7,
    missingOutsideSelection: 2,
  });
  expect(result.writes).toEqual({ proposed: 5, rejected: 1 });
  expect(JSON.stringify(result)).not.toMatch(/loft|stool|stairs/i);
  for (const invalid of [
    check(2, "r7"),
    check(3, "r4"),
    { ...check(4, "r1"), holdout: true },
    { asOf: day(4), evidence: [{ id: "loft-r1", anchor: "not present" }] },
  ])
    expect(() => wikiGaps(steps, [invalid])).toThrow();
  expect(() => wikiGaps([...steps].reverse(), [])).toThrow();
});

it("replays an anchored writer with exactly one scripted call per publication and rejects a policy swap", () => {
  const root = mkdtempSync(join(tmpdir(), "anchored-writer-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  let calls = 0;
  const scripted = (dir, prompt) => {
    calls++;
    const { arrivals } = JSON.parse(prompt.split("\n").at(-1));
    const menu = JSON.parse(readFileSync(join(dir, "response-schema.json"), "utf8")).properties
      .write.items;
    const review = Object.fromEntries(arrivals.map((id) => [id, "use"]));
    const write = arrivals.map((id, i) => add("Filed rehearsal notice " + (i + 1) + ".", id));
    if (calls === 2) {
      const revise = menu.anyOf[1].properties.revise.enum[0];
      write[0] = { revise, text: "The rehearsal notice was revised.", otherSources: [arrivals[0]] };
    }
    const text = JSON.stringify({ review, write });
    const usage = { input_tokens: 50, cached_input_tokens: 0, output_tokens: 10 };
    const events = [
      { type: "item.completed", item: { type: "agent_message", text } },
      { type: "turn.completed", usage },
    ];
    writeFileSync(join(dir, "answer.json"), text, { flag: "wx" });
    writeFileSync(
      join(dir, "events.jsonl"),
      events.map((e) => JSON.stringify(e)).join("\n") + "\n",
      { flag: "wx" },
    );
  };
  for (const n of ["1", "2"])
    for (const mode of ["dry", "live", "rescore"]) runWriter([mode, root, n, "anchored"], scripted);
  expect(calls).toBe(2);
  const [, later] = verifiedHistory(root, 2);
  expect(later.claims.filter((c) => c.sources.length === 2)).toHaveLength(1);
  expect(() => verifiedHistory(root, 2, "paired")).toThrow();
});
