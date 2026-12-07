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
