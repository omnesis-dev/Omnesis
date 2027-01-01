// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CitationReads } from "@omnesis/agent";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  contrastPairs,
  locate,
  readAddresses,
  readVerdict,
  routeScore,
  separate,
} from "../../../brain-life/decisions/locators.mts";
import {
  citations,
  packetsFor,
  resolveReply,
  selections,
} from "../../../brain-life/decisions/lookup.mts";
import { anonymize, gradeLookup } from "../../../brain-life/decisions/reader-rubric.mts";

const record = (days, title, text) => ({ days, page: title, title, text });
const scene = {
  id: "tile-color",
  language: "en",
  ask: "Which glaze should I choose?",
  current: {
    page: "Mosaic",
    title: "Orchid kiln",
    text: "The Orchid kiln offers cobalt or ochre glaze for our mosaic tiles.",
  },
  past: [
    record(
      180,
      "Mosaic rules",
      "Our mosaic tiles must match the badge color of the group on duty.",
    ),
    record(45, "Inventory", "Spare chairs and folding tables are stored beside the easels."),
    record(90, "Orchid shifts", "The group on duty at the Orchid kiln wears a cobalt badge."),
    record(130, "Supplies", "A pencil sharpener and several paint brushes are missing."),
    record(72, "Lights", "Replacement bulbs have arrived and are ready to install."),
    record(220, "Cleaning", "The hallway floor needs to be swept after every workshop."),
  ],
  need: [0, 2],
  answer: "Choose cobalt.",
  reason: "The badge determines the color.",
};
const unclear = structuredClone(scene);
unclear.id = "unknown-color";
unclear.past[2].text = "The group on duty at the Orchid kiln has yet to pick a badge color.";
unclear.need = [];
unclear.answer = "What color will the badge be?";
unclear.reason = "The color is still unspecified.";

it("hides the question and answer and preserves original labels when sorting by age", () => {
  for (const index of [locate, separate]) {
    const input = index(scene);
    expect(input).toBe(index({ current: scene.current, past: scene.past }));
    expect(JSON.parse(input.split("\n").at(-1)).earlierRecordsDaysAgo.map((r) => r.label)).toEqual([
      "r1",
      "r4",
      "r2",
      "r3",
      "r0",
      "r5",
    ]);
  }
});

it("distinguishes a withheld lead from invalid or ambiguous addresses", () => {
  const verdict = {
    route: "rule",
    alternatives: "one",
    condition: "established",
    scope: "matched",
    needed: ["r2", "r0"],
  };
  expect(readVerdict(verdict)).toEqual([2, 0]);
  for (const change of [
    { condition: "unknown" },
    { scope: "expired" },
    { alternatives: "several" },
    { route: "none" },
  ])
    expect(readVerdict({ ...verdict, ...change })).toEqual([]);
  expect(readAddresses({ needed: [] })).toEqual([]);
  for (const needed of [["r0", "r0"], ["r0", "r1", "r2"], ["r6"], ["r01"], ["e1"]]) {
    expect(readAddresses({ needed })).toBeUndefined();
    expect(readVerdict({ ...verdict, needed, scope: "expired" })).toBeUndefined();
  }
});

it("requires a single decisive edit and scores a pair only if both routes are exact", () => {
  expect(contrastPairs([scene, unclear])).toEqual([[0, 1]]);
  expect(() => contrastPairs([scene])).toThrow("Unpaired request");
  const changed = structuredClone(unclear);
  changed.past[1].text = "The spare chairs were returned to storage before closing.";
  expect(() => contrastPairs([scene, changed])).toThrow("Not one decisive change");
  const rescheduled = structuredClone(unclear);
  rescheduled.past[2].days++;
  expect(() => contrastPairs([scene, rescheduled])).toThrow("Different source envelopes");
  const scenes = [[0, 2], [], [2], [0, 2], [0], [], [1], []].map((need) => ({ need }));
  const routes = [[2, 0], [], [2], [2], [], [2], [0], undefined].map(
    (earlier) => earlier && { earlier },
  );
  expect(
    routeScore(scenes, routes, [
      [0, 1],
      [2, 3],
      [4, 5],
      [6, 7],
    ]),
  ).toEqual({
    assigned: 8,
    complete: 2,
    quiet: 1,
    partial: 1,
    wrong: 2,
    omitted: 1,
    invalid: 1,
    offered: 6,
    single: 1,
    two: 1,
    pairs: 4,
    both: 1,
    withClarification: 1,
  });
});

const left = { earlier: [0, 2] };
const right = { earlier: [2, 0] };
const quiet = { earlier: [] };
const scan = [0, 2, 5, 3, 4, 1, 6];

it("narrows only on nonempty agreement and preserves the recency order of a scan", () => {
  expect(selections(scene, left, right)).toEqual({ scan, words: [0, 3, 1], agree: [0, 3, 1] });
  expect(selections(scene, left, { earlier: [0] }).agree).toEqual(scan);
  expect(selections(scene, quiet, quiet).agree).toEqual(scan);
  expect(selections(scene, left, undefined).agree).toEqual(scan);
});

const today = { id: "e0", quote: "offers cobalt or ochre" };
const rule = { id: "e1", quote: "match the badge color" };
const badge = { id: "e3", quote: "wears a cobalt badge" };
const decision = { result: "decide", answer: scene.answer, support: [badge, today, rule] };
const question = { result: "clarify", answer: unclear.answer, support: [today] };

it("fetches each distinct packet once, keeping original IDs, text and read receipts", async () => {
  const snapshots = vi.spyOn(CitationReads.prototype, "snapshot");
  onTestFinished(() => snapshots.mockRestore());
  const packets = await packetsFor(scene, left, right, 0);
  expect(packets.map((p) => p.arms)).toEqual([["words", "agree"], ["scan"]]);
  expect(snapshots.mock.results.map((r) => r.value.length)).toEqual([3, 7]);
  const [short, full] = packets;
  expect(full.records.map((r) => r.id)).toEqual(scan.map((i) => "e" + i));
  expect(short.records).toEqual(
    [0, 3, 1].map((i) => {
      const { title, text, days = 0 } = i ? scene.past[i - 1] : scene.current;
      return { id: "e" + i, title, text, days };
    }),
  );
  expect(JSON.parse(short.input.split("\n").at(-1))).toEqual({
    ask: scene.ask,
    records: short.records,
  });
  expect(citations(resolveReply(decision), short.records)).toEqual([0, 2]);
  expect(citations(resolveReply(question), short.records)).toEqual([]);
  const fallback = await packetsFor(unclear, quiet, quiet, 1);
  expect(fallback.map((p) => p.arms)).toEqual([["scan", "agree"], ["words"]]);
  expect(citations(decision, fallback[0].records)).toBeUndefined();
  snapshots.mockReturnValueOnce([]);
  await expect(packetsFor(scene, quiet, quiet, 1)).rejects.toThrow("Missing read receipt");
});

it("rejects a missing current record, repeated or unfetched IDs, and inexact quotes", () => {
  const records = [
    { ...scene.current, id: "e0" },
    { ...scene.past[0], id: "e1" },
  ];
  for (const support of [
    [rule],
    [today, today],
    [today, badge],
    [today, { ...rule, id: "e01" }],
    [today, { ...rule, quote: today.quote }],
    [today, { ...rule, quote: "badge" }],
    [today, { ...rule, quote: "match the color" }],
    [today, { ...rule, quote: "Mosaic rules" }],
  ])
    expect(citations({ ...decision, support }, records)).toBeUndefined();
  expect(resolveReply({ ...question, answer: "  " })).toBeUndefined();
  expect(resolveReply({ ...question, answer: "a".repeat(901) })).toBeUndefined();
  expect(resolveReply({ ...question, support: Array(8).fill(today) })).toBeUndefined();
});

function reviews() {
  const dir = mkdtempSync(join(tmpdir(), "lookup-reviews-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return (name, rows) => {
    const file = join(dir, name);
    writeFileSync(file, JSON.stringify(rows));
    return file;
  };
}

it("judges shared answers once and sends only real disagreements to a blind tiebreak", () => {
  const study = {
    scenes: [scene, unclear],
    pairs: [[0, 1]],
    submitted: [
      { position: 0, key: "a", arms: ["scan", "agree"], answer: decision, earlier: [0, 2] },
      {
        position: 0,
        key: "b",
        arms: ["words"],
        answer: { ...decision, support: [today, rule] },
        earlier: [0],
      },
      { position: 1, key: "c", arms: ["scan"], answer: question, earlier: [] },
      { position: 1, key: "d", arms: ["words", "agree"], answer: decision },
    ],
  };
  expect(anonymize(study)[0].drafts).toEqual([
    { key: "a", ...decision },
    { key: "b", ...study.submitted[1].answer },
  ]);
  const save = reviews();
  const votes = ["a", "b", "c", "d"].map((key) => ({
    key,
    supported: key !== "d",
    useful: key !== "d",
  }));
  const readers = [
    save("first", votes),
    save(
      "second",
      votes.map((v) => (v.key === "c" ? { ...v, useful: false } : v)),
    ),
  ];
  const disputed = gradeLookup(study, readers, true);
  expect(disputed).toHaveLength(1);
  expect(disputed[0].drafts).toEqual([{ key: "c", ...question }]);
  expect(() => gradeLookup(study, readers, false)).toThrow("Unresolved grades");
  expect(() => gradeLookup(study, [...readers, save("all", votes)], false)).toThrow(
    "Unexpected judgment",
  );
  const notUseful = save("not-useful", [{ key: "c", supported: true, useful: false }]);
  expect(gradeLookup(study, [...readers, notUseful], false).grades.scan).toMatchObject({
    abstained: 1,
    clarified: 0,
    both: 0,
  });
  const result = gradeLookup(study, [...readers, save("tie", [votes[2]])], false);
  expect(result).toMatchObject({
    judged: 4,
    disagreed: 1,
    grades: {
      scan: { correct: 1, two: 1, abstained: 1, clarified: 1, both: 1, unusable: 0 },
      agree: { correct: 1, falseAnswers: 1, unsupported: 1, unusable: 1, both: 0 },
      words: { correct: 0, falseAnswers: 1, unsupported: 1, both: 0 },
    },
  });
});
