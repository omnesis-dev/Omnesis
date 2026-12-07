// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { readWatchDocumentText } from "./document-text.js";
import type { Db } from "../data/types.js";
import type { DocEvent } from "@omnesis/watch/journal";

it("reads the full matching body and never borrows a future revision or deleted document", () => {
  const db = new Database(":memory:") as unknown as Db;
  db.exec("CREATE TABLE documents (id TEXT PRIMARY KEY, content TEXT, content_hash TEXT)");
  const body = "Ordinary material. ".repeat(1000) + "ZX-5042";
  db.prepare("INSERT INTO documents VALUES (?, ?, ?)").run("doc", body, "current");
  const event = { docId: "doc", contentHash: "current" } as DocEvent;
  try {
    expect(readWatchDocumentText(db, event, ["ZX-5042"])).toEqual({
      matchedTerms: ["ZX-5042"],
      truncated: true,
      excerpt: body.slice(body.indexOf("ZX-5042") - 2000),
    });
    db.prepare("UPDATE documents SET content = ?").run(body.replace("ZX-5042", "ZX—5042"));
    expect(readWatchDocumentText(db, event, ["ZX-5042"])?.excerpt).toContain("ZX—5042");
    expect(readWatchDocumentText(db, { ...event, contentHash: "older" })).toBeNull();
    expect(readWatchDocumentText(db, { ...event, contentHash: undefined })).toBeNull();
    db.prepare("DELETE FROM documents").run();
    expect(readWatchDocumentText(db, event)).toBeNull();
  } finally {
    db.close();
  }
});

it("matches regex terms as patterns and centres the excerpt on the match", () => {
  const db = new Database(":memory:") as unknown as Db;
  db.exec("CREATE TABLE documents (id TEXT PRIMARY KEY, content TEXT, content_hash TEXT)");
  const body = "Ordinary material. ".repeat(1000) + "Settle INV-20481 by Friday.";
  db.prepare("INSERT INTO documents VALUES (?, ?, ?)").run("doc", body, "current");
  const event = { docId: "doc", contentHash: "current" } as DocEvent;
  try {
    const read = readWatchDocumentText(db, event, ["INV-\\d{4,6}", "PO-\\d+"], "regex");
    expect(read?.matchedTerms).toEqual(["INV-\\d{4,6}"]);
    expect(read?.truncated).toBe(true);
    expect(read?.excerpt).toContain("INV-20481");
    expect(read?.excerpt.length).toBeLessThan(body.length);
    // The same strings read as literal terms are text nobody wrote.
    expect(readWatchDocumentText(db, event, ["INV-\\d{4,6}"])?.matchedTerms).toEqual([]);
  } finally {
    db.close();
  }
});

it("reads a body built to defeat one pattern as no match for it and keeps the others", () => {
  const db = new Database(":memory:") as unknown as Db;
  db.exec("CREATE TABLE documents (id TEXT PRIMARY KEY, content TEXT, content_hash TEXT)");
  let state = 5;
  const run: string[] = [];
  for (let i = 0; i < 1_000_000; i += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    run.push(state & 1 ? "a" : "b");
  }
  // Decomposed accents before the match: the excerpt is centred on the match
  // in the composed text the pattern read.
  const body = `${"é".repeat(6000)} Settle INV-20481 today. ${run.join("")}`;
  db.prepare("INSERT INTO documents VALUES (?, ?, ?)").run("doc", body, "current");
  const event = { docId: "doc", contentHash: "current" } as DocEvent;
  try {
    const hostile = "(?:[ab]?){45}[ab]*a[ab]{40}#";
    const read = readWatchDocumentText(db, event, [hostile, "INV-\\d{5}"], "regex");
    expect(read?.matchedTerms).toEqual(["INV-\\d{5}"]);
    expect(read?.excerpt.startsWith(`${"\u00e9".repeat(1983)} Settle`)).toBe(true);
    expect(read?.excerpt).toContain("Settle INV-20481 today.");
  } finally {
    db.close();
  }
});
