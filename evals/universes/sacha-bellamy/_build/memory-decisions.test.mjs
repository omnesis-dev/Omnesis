// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, onTestFinished } from "vitest";
import { roster, unpack, prompt, strategies } from "../../../brain-life/decisions/cases.mts";
import { admit, resolveGrades, anonymous } from "../../../brain-life/decisions/judgments.mts";
import { measure, sweep } from "../../../brain-life/decisions/measure.mts";

const practice = roster("practice");
const scene = practice[0];
const note = {
  claim: "For the fern reel use a booth that can deliver a single track.",
  earlier: scene.need,
};

it("keeps the future question out of the writer regardless of editorial instructions", () => {
  const field = roster("field");
  expect(practice).toHaveLength(16);
  expect(field).toHaveLength(48);
  for (const n of [0, 1, 2]) expect(field.filter((s) => s.need.length === n)).toHaveLength(16);
  for (const s of [...practice, ...field]) {
    for (const method of strategies) {
      const text = prompt(s, method);
      expect(text).toBe(prompt({ past: s.past, current: s.current }, method));
      expect(text).not.toContain(s.ask);
      const rows = JSON.parse(text.split("\n").at(-1)).earlierRecordsDaysAgo;
      expect(rows.map((r) => r.days)).toEqual(s.past.map((r) => r.days).toSorted((a, b) => a - b));
      for (const { label, ...r } of rows) expect(r).toEqual(s.past[Number(label.slice(1))]);
    }
  }
});

it("rejects a malformed, oversized or ambiguous draft as a whole", () => {
  const draft = { claim: "The ticket awaits a reply.", supporting: ["r3", "r2"] };
  expect(unpack(draft)).toEqual({ claim: draft.claim, earlier: [3, 2] });
  for (const supporting of [["r1", "r1"], ["r6"], ["r3", "r2", "r0"], ["other"]])
    expect(unpack({ ...draft, supporting })).toBeUndefined();
  for (const claim of [" ", "<old>", "two\nlines", "x".repeat(171)])
    expect(unpack({ ...draft, claim })).toBeUndefined();
});

it("requires both reviewers, resolves only disagreements and binds grades to the actual draft", () => {
  const folder = mkdtempSync(join(tmpdir(), "editorial-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const save = (name, rows) => {
    const p = join(folder, name);
    writeFileSync(p, JSON.stringify(rows));
    return p;
  };
  const run = {
    scenes: [scene],
    summary: { receipt: { bank: "practice", protocol: "one" } },
    decisions: { edit: [note], consequence: [undefined] },
  };
  const hidden = anonymous(run);
  expect(hidden).toEqual([
    { current: scene.current, past: scene.past, drafts: [{ ...note, key: expect.any(String) }] },
  ]);
  const a = { key: hidden[0].drafts[0].key, supported: true, useful: true };
  const no = { ...a, supported: false, useful: false };
  const ok = save("first", [a]),
    reject = save("second", [no]);
  expect(() => resolveGrades(run, [ok, ok])).toThrow("Repeated reviewer");
  expect(resolveGrades(run, [ok, reject]).dispute).toEqual(hidden);
  expect(() => admit(run, [ok, reject])).toThrow("Adjudicate");
  expect(admit(run, [ok, reject, save("third", [no])]).approved.edit).toEqual([undefined]);
  expect(admit(run, [ok, reject, save("third", [a])]).results.edit.helpfulComplete).toBe(1);
  expect(() => resolveGrades(run, [ok, save("second", [a, a])])).toThrow("Repeated judgment");
  run.decisions.edit = [{ ...note, claim: "A different draft." }];
  expect(() => resolveGrades(run, [ok, save("second", [a])])).toThrow("Missing judgment");
});

it("opens three short originals together or withdraws all claim authority after an edit", async () => {
  expect(scene.need).toHaveLength(2);
  for (const mode of ["ordinary", "reversed", "crowded"]) {
    const r = await measure(scene, note, mode);
    expect(r).toMatchObject({
      ready: 1,
      opened: 3,
      visible: 1,
      quoteError: 0,
      partial: 0,
      invalid: 0,
    });
    expect(r.highlight).toBeLessThanOrEqual(1350);
  }
  for (const mode of ["withdrawn", "counted"])
    expect(await measure(scene, note, mode)).toMatchObject({ stale: 0, opened: 0, invalid: 0 });
  expect(await measure(scene, undefined, "ordinary")).toMatchObject({
    ready: 0,
    partial: 0,
    invalid: 0,
  });
  const many = await sweep(practice.slice(0, 2), [note, undefined], ["unrelated"]);
  expect(many.unrelated).toMatchObject({ joint: 0, invalid: 0, wrong: 0 });
}, 20000);
