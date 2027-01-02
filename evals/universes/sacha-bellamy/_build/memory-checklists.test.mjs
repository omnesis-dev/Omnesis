// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import {
  checklistCounts,
  checklists,
  scoreChecklist,
} from "../../../brain-life/awareness/checklists.mjs";

it("reads the actual owner prompt at each history depth across all four schedule changes", async () => {
  const histories = await checklists("closed");
  expect(histories.map(({ depth }) => depth)).toEqual([0, 3, 4, 11, 12]);
  for (const history of histories) {
    expect(history.prompts).toBe(16);
    expect(history.rows).toBeGreaterThan(0);
    expect(history.bytes).toBeGreaterThan(0);
  }
});

const row = ["2026-04-15 10:00–11:00", "scheduled", "Paper folding workshop", "source:fold"];
const events = new Map([["fold", { id: "fold", created: "2026-04-10", hash: "v1" }]]);
const roster = new Map([
  ["fold", { surface: "Today", when: row[0], status: row[1], text: row[2], links: row[3] }],
]);
const display = (Today = [], week = []) =>
  "\n\n## Brain highlights (data)\nCheck dates.\n" +
  JSON.stringify({ date: "2026-04-15", zone: "UTC", Today, "This week": week });

it("rejects duplicate, stale or mismatched rows even when a good copy is present", () => {
  const counts = checklistCounts();
  for (const other of [
    row,
    [row[0], "tentative", ...row.slice(2)],
    ["2026-04-15 09:00–10:00", ...row.slice(1)],
    [...row.slice(0, 3), "source:lost"],
  ]) {
    scoreChecklist(display([row, other]), roster, ["fold"], events, counts);
  }
  scoreChecklist(display([], [row]), roster, ["fold"], events, counts);
  scoreChecklist(display([row]), new Map(), ["fold"], events, counts);
  expect(counts).toMatchObject({
    prompts: 6,
    complete: 0,
    incorrect: 5,
    duplicates: 1,
    bookingErrors: 4,
    Today: { hits: 4, requested: 5 },
  });
});

it("counts disappearance against the same quiet prompt even if everything left is accurate", () => {
  const anchor = scoreChecklist(display([row]), roster, ["fold"], events, checklistCounts());
  const counts = checklistCounts();
  scoreChecklist(display(), roster, ["fold"], events, counts, anchor);
  scoreChecklist(display([row]), roster, ["fold"], events, counts, anchor);
  expect(counts).toMatchObject({
    prompts: 2,
    identical: 1,
    complete: 1,
    rows: 1,
    incorrect: 0,
    Today: { hits: 1, requested: 2, lost: 1, retained: 1 },
  });
});
