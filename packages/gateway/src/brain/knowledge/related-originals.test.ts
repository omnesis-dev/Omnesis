// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { prepareKnowledgeCues, publishKnowledgeCues } from "./cue-index.js";
import { relatedOriginals } from "./related-originals.js";
import { saveKnowledgeNode } from "./storage.js";
import { queryPlan, recordStatements } from "./test-utils.js";

function permitHistory() {
  const path = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  const db = createFreshTestDatabase(path);
  onTestFinished(() => {
    db.close();
    for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(path + suffix, { force: true });
  });
  const insert = db.prepare(`INSERT INTO documents
    (id,provider_id,source_id,external_id,title,content,content_hash,metadata,
     source_created_at,source_updated_at,ingested_at,updated_at)
    VALUES(?1,'fixture',?2,?1,?1,'Original','v1','{}','2020-01-01','2020-01-01','2020-01-01','2020-01-01')`);
  for (const id of ["request", "permit", "manual"]) insert.run({ 1: id, 2: "fixture:" + id });
  saveKnowledgeNode(
    db,
    {
      id: "ceramics",
      kind: "wiki",
      title: "Kiln access",
      expectedRevision: 0,
      markdown: '<claim id="access" refs="source:request source:permit">Access granted.</claim>',
      claims: [{ id: "access", supportLogic: "all" }],
      inputVersions: { "source:request": "v1", "source:permit": "v1" },
    },
    1,
  );
  const entries = Array.from({ length: 64 }, (_, i) => "entry-" + i);
  saveKnowledgeNode(
    db,
    {
      id: "catalogue",
      kind: "wiki",
      title: "Workshop catalogue",
      expectedRevision: 0,
      markdown: entries
        .map(
          (id) =>
            `<claim id="${id}" refs="source:request source:manual source:permit">Index ${id}.</claim>`,
        )
        .join("\n"),
      claims: entries.map((id) => ({ id, relations: { "source:request": "context" as const } })),
      inputVersions: { "source:request": "v1", "source:manual": "v1", "source:permit": "v1" },
    },
    2,
  );
  return db;
}

it("finds older joint evidence behind newer context links and rejects mixed claims", () => {
  const db = permitHistory();
  const links = relatedOriginals(db, ["request"]);
  expect(links).toMatchObject([{ edge: "co-support", ref: { documentId: "permit" } }]);
  expect(links[0]?.joint?.[0]?.slice().sort()).toEqual(["permit", "request"]);
  const focus = { question: "Kiln access", at: 2 };
  expect(relatedOriginals(db, ["request"], focus)).toEqual(links);
  // Ignoring context on the forward lookup would turn a mixed claim into a false pair.
  expect(relatedOriginals(db, ["manual"])).toEqual([]);
  db.exec("INSERT INTO removed_sources(id,removed_at) VALUES('fixture:permit',3)");
  expect(relatedOriginals(db, ["request"])).toEqual([]);
  expect(relatedOriginals(db, ["request"], focus)).toEqual([]);
});

it("seeks from source to supporting claims and back to every dependency without a sort", () => {
  const db = permitHistory();
  const { statements, stop } = recordStatements(db);
  try {
    relatedOriginals(db, ["request", "manual"]);
  } finally {
    stop();
  }
  // The separate recursive visibility check also traverses dependencies.
  const plans = [...statements]
    .filter(([sql]) => /^\s*SELECT\b[\s\S]*\bFROM knowledge_dependencies\b/.test(sql))
    .flatMap(([sql, params]) => queryPlan(db, sql, params));
  expect(plans).toContainEqual(expect.stringContaining("knowledge_source_support (target_id=?)"));
  expect(plans).toContainEqual(expect.stringContaining("(node_id=? AND claim_id=?)"));
  expect(plans).not.toContainEqual(
    expect.stringMatching(/TEMP B-TREE|SCAN knowledge_dependencies/),
  );
});

it("offers the supporting originals of a matching page only on request while the sources are current", () => {
  const db = permitHistory();
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  const focus = { question: "What permission was granted?", at: 3 };
  const leads = (leadQuery?: string) =>
    relatedOriginals(db, ["manual"], { ...focus, direct: { candidates: ["manual"], leadQuery } })
      .filter((hit) => hit.edge === "claim")
      .map((hit) => hit.ref.documentId)
      .sort();
  expect(leads()).toEqual([]);
  expect(leads(focus.question)).toEqual([]);
  const translated = focus.question + " Kiln access";
  expect(leads(translated)).toEqual(["permit", "request"]);
  db.exec("INSERT INTO removed_sources(id,removed_at) VALUES('fixture:permit',3)");
  expect(leads(translated)).toEqual([]);
});
