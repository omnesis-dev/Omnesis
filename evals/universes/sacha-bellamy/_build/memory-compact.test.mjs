// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import {
  assemble,
  chapters,
  compact,
  fullSupport,
  inputs,
} from "../../../brain-life/stages/compact.mts";
import { worlds } from "../../../brain-life/stages/cases.mts";

it("keeps outcomes, alternate texts, earlier details from the key and future questions hidden", () => {
  const stories = chapters();
  expect(stories).toHaveLength(30);
  const rows = inputs("chapters");
  expect(rows).toHaveLength(60);
  for (const [i, { story, view, choice }] of worlds(stories).entries()) {
    expect(rows[i].view).toEqual(view);
    const text = compact(rows[i]);
    expect(text).not.toContain(story.ask);
    expect(text).not.toContain(story[choice === "a" ? "b" : "a"]);
    expect(text).not.toContain(story.answerA);
    expect(text).not.toContain(story.answerB);
    expect(text).not.toContain("statusA");
    expect(JSON.parse(text.split("\n").at(-1)).records.map((r) => r.source)).toEqual([
      "1",
      "2",
      "3",
    ]);
  }
});

const view = {
  title: "Workshop",
  records: [
    { source: "1", body: "There are two boxes. Use the wooden box." },
    { source: "2", body: "The tools are in the blue box." },
  ],
};
const state = {
  evidence: [
    { source: "1", sentence: 1 },
    { source: "1", sentence: 2 },
  ],
  text: "Use the wooden box.",
  modality: "recommendation",
  attribution: "",
};
const answer = { state, detail: null, context: null };
it("keeps slots separate and never turns a bad coordinate into whole-source authority", () => {
  const invalid = { ...state, evidence: [...state.evidence, { source: "2", sentence: 9 }] };
  const page = assemble(view, { ...answer, context: invalid });
  expect(page.offered).toBe(2);
  expect(page.kept).toHaveLength(1);
  expect(page.kept[0].support).toHaveLength(2);
  const full = fullSupport(view, page);
  expect(full.kept[0].support).toEqual([{ source: "1", quote: view.records[0].body }]);
  expect(full.kept[0].text).toBe(page.kept[0].text);
  expect(full.units).toBe(page.units);
  expect(page.kept[0].support).toHaveLength(2);
  expect(assemble(view, { ...answer, state: null }).kept).toEqual([]);
});
it("rejects the whole page when only an optional slot has usable support", () => {
  for (const patch of [
    { text: " " },
    { evidence: [] },
    { evidence: [{ source: "2", sentence: 99 }] },
    { evidence: [{ source: "absent", sentence: 1 }] },
  ]) {
    // Even identical prose in a surviving optional slot cannot supply the state.
    const page = assemble(view, { ...answer, state: { ...state, ...patch }, detail: state });
    expect(page).toMatchObject({ offered: 2, kept: [] });
    expect(fullSupport(view, page).kept).toEqual([]);
  }
});
it("uses the same total and per-statement limits before and after expanding evidence", () => {
  const line = (n) => ({ ...state, text: "x".repeat(n) });
  for (const [n, m, k, fits] of [
    [150, 110, 100, true],
    [151, 90, 90, false],
    [124, 124, 124, false],
  ]) {
    const page = assemble(view, { state: line(n), detail: line(m), context: line(k) });
    expect(page.fits).toBe(fits);
    expect(fullSupport(view, page).fits).toBe(fits);
  }
});
