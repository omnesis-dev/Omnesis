// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { DayIndex, readDayIndex } from "./imessage-day-index.js";

const DAY = "chat-1:2026-03-02";
const OTHER_DAY = "chat-1:2026-03-03";

describe("DayIndex, how many documents a day and its attachments took", () => {
  test("anything not recorded is one document, and a count of one is not kept", () => {
    const index = new DayIndex();
    expect(index.partsOf(DAY)).toBe(1);
    index.setParts(`${DAY}/att/a1`, 3);
    expect(index.partsOf(`${DAY}/att/a1`)).toBe(3);
    index.setParts(`${DAY}/att/a1`, 1);
    expect(index.partsOf(`${DAY}/att/a1`)).toBe(1);
    expect(index.encode().parts).toBeUndefined();
  });

  test("forgetting a day forgets its own count and its attachments', and no other day's", () => {
    const index = new DayIndex();
    index.setParts(DAY, 2);
    index.setParts(`${DAY}/att/a1`, 3);
    index.setParts(`${DAY}/att/a2`, 2);
    index.setParts(OTHER_DAY, 4);
    index.setParts(`${OTHER_DAY}/att/a1`, 5);
    // A chat whose id merely starts with this day's key is another day.
    index.setParts(`${DAY}0/att/a1`, 6);

    index.delete(DAY);

    expect(index.encode().parts).toEqual({
      [OTHER_DAY]: 4,
      [`${OTHER_DAY}/att/a1`]: 5,
      [`${DAY}0/att/a1`]: 6,
    });
  });

  test("counts survive being stored and read back, and a malformed record is dropped whole", () => {
    const index = new DayIndex();
    index.setParts(`${DAY}/att/a1`, 3);
    const stored = JSON.parse(JSON.stringify({ ...index.encode(), days: {} })) as unknown;
    const read = readDayIndex(stored);
    expect(read.parts).toEqual({ [`${DAY}/att/a1`]: 3 });
    expect(DayIndex.decode(read).partsOf(`${DAY}/att/a1`)).toBe(3);

    for (const parts of [{ [DAY]: 1 }, { [DAY]: 2.5 }, { [DAY]: "3" }, "x"]) {
      expect(readDayIndex({ days: {}, parts }).parts).toBeUndefined();
    }
  });
});
