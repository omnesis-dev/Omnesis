// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Where stored items sit: the one-item read and the many-item read must agree
 * on every shape a source produces, and both must start from the item index,
 * whatever the planner would choose for a source with many documents.
 */

import { existsSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { upsertDocuments } from "../data/repositories/DocumentRepository.js";
import { chatDay, type ChatDayMessage } from "../testing/chat-day.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import {
  ITEM_HOLDERS_SQL,
  ITEM_ROWS_IN_SOURCE_SQL,
  ITEM_ROWS_IN_STREAM_SQL,
  itemHoldersInSource,
  itemRowsInSource,
} from "./item-reads.js";
import type { Db } from "../data/types.js";

const SOURCE = "synth-chat:team";
const OTHER_SOURCE = "synth-chat:family";

let db: Db;
let dbPath: string;

beforeEach(() => {
  dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
});

afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
});

function messages(ids: readonly string[]): ChatDayMessage[] {
  return ids.map((id, index) => ({
    id,
    at: new Date(Date.parse("2026-03-02T08:00:00.000Z") + index * 1_000).toISOString(),
    name: "Test Author",
    words: `Invented message ${id}`,
  }));
}

function store(externalId: string, ids: readonly string[], sourceId = SOURCE, stream = ""): string {
  upsertDocuments(
    db,
    [chatDay({ sourceId, externalId, messages: messages(ids) })],
    stream === "" ? {} : { streams: { [sourceId]: stream } },
  );
  return db
    .prepare<[string, string, string], { id: string }>(
      "SELECT id FROM documents WHERE source_id = ? AND external_id = ? AND stream_id = ?",
    )
    .get(sourceId, externalId, stream)!.id;
}

/** What the one-item read says about each id, shaped like the many-item read's answer. */
function oneByOne(stream: string, ids: readonly string[]): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const id of ids) {
    const rows = itemRowsInSource(db, SOURCE, stream, id);
    if (rows.length > 0)
      found.set(
        id,
        rows.map((row) => row.documentId),
      );
  }
  return found;
}

function plan(sql: string, params: unknown[]): string[] {
  return (
    db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as {
      detail: string;
    }[]
  ).map((step) => step.detail);
}

describe("finding where many items sit at once", () => {
  it("finds nothing for no ids", () => {
    store("team/day-1", ["m-1"]);
    expect(itemHoldersInSource(db, SOURCE, "", [])).toEqual(new Map());
  });

  it("agrees with the one-item read on missing, single, moved and foreign items", () => {
    const day = store("team/day-1", ["m-1", "m-2", "m-3"]);
    // m-3 also sits in a later part, as when a source re-cuts a day.
    const part = store("team/day-1#part-2", ["m-3", "m-4"]);
    // The same ids in another source and in another stream are not this one's.
    store("family/day-1", ["m-1", "m-5"], OTHER_SOURCE);
    store("team/day-1", ["m-2", "m-6"], SOURCE, "phone-b");

    const ids = ["m-1", "m-2", "m-3", "m-4", "m-5", "m-6", "m-missing"];
    const many = itemHoldersInSource(db, SOURCE, "", ids);
    expect(many).toEqual(oneByOne("", ids));
    expect(many.get("m-3")).toEqual([day, part].sort());
    expect(many.has("m-5"), "an item of another source was found").toBe(false);
    expect(many.has("m-6"), "an item of another stream was found").toBe(false);
    expect(itemHoldersInSource(db, SOURCE, "phone-b", ids)).toEqual(oneByOne("phone-b", ids));
  });

  it("agrees with the one-item read past the ids one statement asks for", () => {
    const ids = Array.from({ length: 5_003 }, (_, n) => `m-${String(n).padStart(5, "0")}`);
    store("team/conversation", ids.slice(0, 4_000));
    store("team/conversation-2", ids.slice(3_990));
    const wanted = [...ids, "m-missing"];

    const many = itemHoldersInSource(db, SOURCE, "", wanted);
    expect(many.size).toBe(ids.length);
    expect(many).toEqual(oneByOne("", wanted));
  });
});

describe("the plans of the reads that find an item in a source", () => {
  // Without planner statistics SQLite starts these joins from the source's
  // documents; with them it may not. The plan must not depend on which.
  for (const analyzed of [false, true]) {
    const statistics = analyzed ? "with planner statistics" : "without planner statistics";

    function sourceWithManyDocuments(): void {
      for (let n = 0; n < 50; n++) store(`team/day-${n}`, [`m-${n}`]);
      if (analyzed) db.exec("ANALYZE");
    }

    it(`start from the item index and seek each document by id, ${statistics}`, () => {
      sourceWithManyDocuments();
      for (const [sql, params] of [
        [ITEM_ROWS_IN_SOURCE_SQL, ["m-1", SOURCE]],
        [ITEM_ROWS_IN_STREAM_SQL, ["m-1", SOURCE, ""]],
      ] as const) {
        const steps = plan(sql, [...params]);
        expect(steps[0], `scanned the source's documents: ${steps.join(" | ")}`).toMatch(
          /^SEARCH i USING (COVERING )?INDEX idx_document_items_item \(item_id=\?\)/,
        );
        expect(steps[1], steps.join(" | ")).toMatch(
          /^SEARCH d USING (COVERING )?INDEX \S+ \(id=\?\)/,
        );
        expect(steps.join(" | "), "sorted the copies it found").not.toContain("TEMP B-TREE");
      }
    });

    it(`asks the many-item read for each id in turn, ${statistics}`, () => {
      sourceWithManyDocuments();
      const steps = plan(ITEM_HOLDERS_SQL, ['["m-1","m-2"]', SOURCE, ""]);
      expect(steps[0], steps.join(" | ")).toMatch(/^SCAN wanted VIRTUAL TABLE/);
      expect(steps[1], `scanned the source's documents: ${steps.join(" | ")}`).toMatch(
        /^SEARCH i USING (COVERING )?INDEX idx_document_items_item \(item_id=\?\)/,
      );
      expect(steps[2], steps.join(" | ")).toMatch(
        /^SEARCH d USING (COVERING )?INDEX \S+ \(id=\?\)/,
      );
    });
  }
});
