// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { describe, expect, test } from "vitest";
import { imessageNs } from "./testing/imessage-chat-db.js";
import { imessageDateToDate } from "./epoch.js";
import { messageAtOrAfterCutoff, messageCutoffCondition } from "./imessage-dates.js";

describe("iMessage cutoff date units", () => {
  test.each([
    "1969-12-31T23:59:59Z",
    "1970-01-01T00:00:00Z",
    "2001-01-01T00:00:00Z",
    "2024-02-05T12:00:00Z",
  ])("%s agrees in SQL, row filtering and decoded dates", (cutoff) => {
    const cutoffNs = imessageNs(new Date(cutoff));
    const date = imessageNs(new Date("2024-02-05T12:00:00Z"));
    const samples = [0, date - 1e9, date, date + 1e9, date / 1e9 - 1, date / 1e9, date / 1e9 + 1];
    const db = new Database(":memory:");
    try {
      db.exec("CREATE TABLE message (date INTEGER)");
      const insert = db.prepare("INSERT INTO message (date) VALUES (?)");
      for (const sample of samples) insert.run(sample);
      const condition = messageCutoffCondition(cutoffNs);
      const rows = db
        .prepare(`SELECT m.date FROM message m WHERE ${condition.sql} ORDER BY m.ROWID`)
        .all(...condition.params) as Array<{ date: number }>;
      const expected = samples.filter(
        (sample) => imessageDateToDate(sample).getTime() >= Date.parse(cutoff),
      );
      expect(samples.filter((sample) => messageAtOrAfterCutoff(sample, cutoffNs))).toEqual(
        expected,
      );
      expect(rows.map((row) => row.date)).toEqual(expected);
    } finally {
      db.close();
    }
  });
});
