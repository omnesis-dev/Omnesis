// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { expect, it, onTestFinished } from "vitest";
import { replyTicket, prepareReplyPromotion, LINK_WINDOW } from "./reply-links.js";
import { createKnowledgeTables } from "./schema.js";
import { queryPlan, recordStatements } from "./test-utils.js";

it("does not assume a graph or discovery ledger in a replay store", () => {
  const db = new Database(":memory:");
  onTestFinished(() => {
    db.close();
  });
  expect(replyTicket(db, "reply")).toBeNull();
  expect(prepareReplyPromotion(db, "reply", "request")).toBeUndefined();
  createKnowledgeTables(db);
  expect(prepareReplyPromotion(db, "reply", "request")).toBeUndefined();
  db.exec(`CREATE TABLE document_links(id INTEGER PRIMARY KEY,source_doc_id,target_doc_id,link_type);
    INSERT INTO document_links VALUES(1,'reply','request','replies-to')`);
  expect(replyTicket(db, "reply")).toBeNull();
  db.exec(`CREATE INDEX idx_document_links_source_type ON document_links(source_doc_id,link_type);
    CREATE INDEX idx_document_links_target_type ON document_links(target_doc_id,link_type)`);
  expect(replyTicket(db, "reply")).not.toBeNull();
});

it("fences only the indexed outgoing reply window, counting unresolved rows before filtering", () => {
  const db = new Database(":memory:");
  onTestFinished(() => {
    db.close();
  });
  db.exec(`CREATE TABLE document_links(id INTEGER PRIMARY KEY,source_doc_id,target_doc_id,link_type);
    CREATE INDEX idx_document_links_source_type ON document_links(source_doc_id,link_type);
    CREATE INDEX idx_document_links_target_type ON document_links(target_doc_id,link_type);
    INSERT INTO document_links VALUES(1,'reply','outside','replies-to');
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<${LINK_WINDOW})
    INSERT INTO document_links SELECT i+1,'reply',NULL,'replies-to' FROM n;`);
  const { statements, stop } = recordStatements(db);
  expect(replyTicket(db, "reply")).toBeNull();
  stop();
  const plan = [...statements]
    .filter(([sql]) => sql.includes("FROM document_links"))
    .flatMap(([sql, args]) => queryPlan(db, sql, args));
  expect(plan).toContainEqual(
    expect.stringContaining("idx_document_links_source_type (source_doc_id=? AND link_type=?)"),
  );
  expect(plan.some((step) => /TEMP B-TREE|SCAN document_links/.test(step))).toBe(false);
  db.exec("UPDATE document_links SET target_doc_id='first' WHERE id=2");
  const first = replyTicket(db, "reply");
  expect(first).not.toBeNull();
  db.exec(`INSERT INTO document_links(source_doc_id,target_doc_id,link_type)
    VALUES('other','reply','replies-to'),('reply','other','part-of-thread');
    UPDATE document_links SET target_doc_id='ignored' WHERE id=1`);
  expect(replyTicket(db, "reply")).toEqual(first);
  db.exec("UPDATE document_links SET target_doc_id='second' WHERE id=2");
  expect(replyTicket(db, "reply")).not.toEqual(first);
});
