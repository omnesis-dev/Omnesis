// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { episodes } from "../../../brain-life/cases.ts";
import { database, populate } from "../../../brain-life/replay.mts";
import { prompt, score, scripted } from "../../../brain-life/score.mts";
import { history } from "../../../brain-life/history.ts";

it("replays every authored episode through the production cue index and persists grounded selections", () => {
  const db = database();
  try {
    expect(episodes).toHaveLength(160);
    const replay = populate(db, episodes, false);
    expect(replay.trace).toHaveLength(480);
    for (const trace of replay.trace) expect(trace.targets.length).toBeLessThanOrEqual(4);
    expect(prompt(replay)).not.toContain('"action":');
    const result = score(db, replay, scripted(replay));
    expect(result.synthesis.saved).toBe(result.retrieval.joint);
    expect(result.synthesis.grounded).toBe(result.retrieval.combined);
    expect(result.synthesis.unsupported).toBe(0);
    expect(result.synthesis.saved).toBeGreaterThan(0);
    expect(
      db.prepare("SELECT count(*) n FROM knowledge_claims WHERE verification='verified'").get(),
    ).toEqual({ n: 0 });
  } finally {
    db.close();
  }
}, 60000);

it("withholds authority when citations are invented, swapped, duplicated or missing", () => {
  const db = database();
  try {
    const replay = populate(db, episodes.slice(0, 4), false);
    const answers = scripted(replay);
    answers[0].prior = "Z:This was never in the source";
    answers[1].evidence = answers[1].prior;
    answers.pop();
    answers.push(answers[2]);
    const result = score(db, replay, answers);
    expect(result.synthesis.saved).toBe(0);
    expect(result.synthesis.unsupported).toBe(1);
    expect(result.synthesis.unique).toBe(2);
  } finally {
    db.close();
  }
});
it("reconstructs a decade from a fixed clock and counts outages separately from sedentary days", () => {
  let records = 0,
    outages = 0;
  for (const { summary, events } of history()) {
    if (!summary.samples) outages++;
    records += events.length;
  }
  expect(records).toBeGreaterThan(280000);
  expect(outages).toBe(24);
});
