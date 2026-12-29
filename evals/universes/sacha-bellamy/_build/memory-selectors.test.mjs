// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { catalog, questions } from "../../../brain-life/selectors/catalog.mjs";
import { replay } from "../../../brain-life/selectors/replay.mjs";
import { demo, grade, summarize } from "../../../brain-life/selectors/trial.mjs";

const empty = { opened: [], visible: [], proof: [], reused: false, invalid: false, stale: false };
const sent = (...ids) => ({ ...empty, opened: ids, visible: ids, proof: ids });
const ask = (row) => grade(1, 0, row);
it("separates initial background, wrong-only, mixed, silence and requests with no answer", () => {
  expect(ask({ ...sent(1), visible: [0, 1] })).toMatchObject({
    correct: true,
    otherVisible: true,
    onlyDesired: false,
  });
  expect(ask(sent(0))).toMatchObject({ wrongOnly: true, priorInstead: true });
  expect(ask(sent(1, 0))).toMatchObject({ mixed: true, wrongOnly: false });
  expect(ask(empty)).toMatchObject({ missed: true, correct: false });
  expect(grade(null, 0, empty).withheld).toBe(true);
  expect(grade(null, 0, sent(0))).toMatchObject({ leaked: true, wrongOnly: false });
});
it("cannot earn a clean opening or withhold with an invalid receipt or expired text", () => {
  expect(ask({ ...sent(1), proof: [] })).toMatchObject({ invalid: true, good: false });
  expect(ask({ ...sent(1), visible: [] })).toMatchObject({ invalid: true, good: false });
  expect(grade(null, 0, { ...empty, stale: true }).good).toBe(false);
});
it("counts a collision even if another trained case exactly offsets the loss", () => {
  const result = summarize([
    [
      { fresh: ask(sent(1)), trained: ask(sent(0)), eligible: true },
      { fresh: ask(empty), trained: ask(sent(1)), eligible: true },
    ],
  ]);
  expect(result).toMatchObject({
    fresh: { correct: 1 },
    trained: {
      correct: 1,
      wrongOnly: 1,
      priorRecord: { wanted: 0, correct: 0 },
      differentRecord: { wanted: 2, correct: 1 },
    },
    lost: 1,
    rescued: 1,
    newWrong: 1,
  });
  expect(() => summarize([[]])).toThrow();
});
it("changes one span at a time and rejects an unchanged or missing selector", () => {
  const first = catalog("demo").rows[0];
  const test = (fragment) => questions([first[0], first[1], fragment, "same"]);
  expect(test(["Shelf {}?", "K", "Q"])).toEqual(["Shelf K?", "Shelf Q?"]);
  expect(() => test(["Shelf {}?", "K", "K"])).toThrow();
  expect(() => test(["Shelf {} or {}?", "K", "Q"])).toThrow();
});
it.each(["withdraw", "exclude"])("revokes the cited original after %s", async (mode) => {
  const { rows } = catalog("demo");
  const trial = rows.find((r) => r[3] === mode);
  for (const result of await replay(trial)) {
    for (const arm of [result.fresh, result.trained]) {
      expect(arm.stale).toBe(false);
      expect(arm.proof).not.toContain(trial[1][0]);
    }
  }
});
it("runs every public contrast through independent fresh and citation-trained sessions", async () => {
  const result = await demo();
  expect(result).toMatchObject({
    pairs: 10,
    fresh: { wanted: 15, absent: 5, reused: 0 },
    trained: { wanted: 15, absent: 5 },
  });
});
