// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { knowledgeLookup, withKnowledgeLookups, knowledgeTablePresent } from "./read-lookups.js";

it("reads missing and present ledgers separately per store and after schema changes", () => {
  const db = new Database(":memory:");
  const other = new Database(":memory:");
  try {
    const read = (store: Database.Database) =>
      withKnowledgeLookups(store, () => knowledgeTablePresent(store, "removed_sources"));
    other.exec("CREATE TABLE removed_sources(id TEXT PRIMARY KEY)");
    withKnowledgeLookups(db, () => {
      expect(read(db)).toBe(false);
      expect(read(other)).toBe(true);
      expect(read(db)).toBe(false);
    });
    db.exec("CREATE TABLE removed_sources(id TEXT PRIMARY KEY)");
    expect(read(db)).toBe(true);
    db.exec("DROP TABLE removed_sources");
    expect(read(db)).toBe(false);
  } finally {
    db.close();
    other.close();
  }
});

it("reuses only compiled queries across one proof walk and releases them on interruption", () => {
  const first = new Database(":memory:");
  const second = new Database(":memory:");
  try {
    const read = (db = first) =>
      knowledgeLookup<[string], { state: string }>(db, "SELECT state FROM routes WHERE id=?");
    for (const db of [first, second])
      db.exec(
        "CREATE TABLE routes(id TEXT PRIMARY KEY, state TEXT); INSERT INTO routes VALUES ('x','active'),('y','pending')",
      );
    const outside = read();
    let firstWalk: ReturnType<typeof read> | undefined;
    expect(() =>
      withKnowledgeLookups(first, () => {
        firstWalk = read();
        expect(firstWalk).not.toBe(outside);
        expect(firstWalk.get("x")).toEqual({ state: "active" });
        expect(read().all("y")).toEqual([{ state: "pending" }]);
        expect(withKnowledgeLookups(first, read)).toBe(firstWalk);
        withKnowledgeLookups(second, () => expect(read(second)).not.toBe(firstWalk));
        first.exec("DELETE FROM routes WHERE id='x'");
        expect(read().get("x")).toBeUndefined();
        expect(read(second).get("x")).toEqual({ state: "active" });
        throw Error("cancel");
      }),
    ).toThrow("cancel");
    expect(firstWalk).toBeDefined();
    expect(read()).not.toBe(firstWalk);
    expect(withKnowledgeLookups(first, read)).not.toBe(firstWalk);
  } finally {
    first.close();
    second.close();
  }
});
