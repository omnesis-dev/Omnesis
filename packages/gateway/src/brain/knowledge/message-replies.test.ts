// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { rmSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { upsertSourceDocumentProfiles } from "../../data/repositories/SourceDocumentProfileRepository.js";
import { relatedOriginals } from "./related-originals.js";
import { queryPlan, recordStatements } from "./test-utils.js";
import { matchWorldChanges } from "./world-routing.js";
import { readKnowledgeSourceRevision } from "./source-revision.js";
import { saveKnowledgeNode } from "./storage.js";

function fixture() {
  const file = join(tmpdir(), "omnesis-test-" + randomUUID() + ".db");
  const db = createFreshTestDatabase(file);
  onTestFinished(() => {
    db.close();
    rmSync(file, { force: true });
  });
  function publish() {
    upsertSourceDocumentProfiles(
      db,
      [
        {
          sourceType: "postbox",
          profile: {
            documentTypes: ["email"],
            personRoles: [],
            metadataFields: [],
            messageReply: {
              documentType: "email",
              messageIdPath: "extra.stamp",
              inReplyToPath: "extra.parent",
              draftPath: "extra.pending",
            },
          },
        },
      ],
      1,
    );
  }
  const insert =
    db.prepare(`INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,metadata,source_created_at,source_updated_at,ingested_at,updated_at)
 VALUES (?1,'frame',?2,?1,?1,?3,?1,?4,'2026-04-12','2026-04-12','2026-04-12','2026-04-12')`);
  function add(
    id: string,
    stamp: unknown,
    parent?: unknown,
    other: Record<string, unknown> = {},
    source = "postbox:first",
  ) {
    insert.run({
      1: id,
      2: source,
      3: id === "ack" ? "Yes." : "The orchard permit is pending.",
      4: JSON.stringify({
        documentType: "email",
        extra: { threadId: "same", stamp, parent, ...other },
      }),
    });
  }
  const near = (key: string) =>
    relatedOriginals(db, [key])
      .filter((r) => r.edge === "replies-to")
      .map((r) => r.ref.documentId)
      .sort();
  add("opening", "First");
  add("seed", "Request", "First");
  add("ack", "Reply", "Request");
  return { db, publish, add, near };
}

it("locates both reply directions in existing originals only after profile publication, without populating the graph", () => {
  const { db, publish, near, add } = fixture();
  expect(near("seed")).toEqual([]);
  publish();
  add("same-topic", "Thread", "First");
  add("other-account", "Reply", "Request", {}, "postbox:second");
  add("case", "Case", "request");
  add("draft", "Draft", "Request", { pending: true });
  add("malformed", "Bad", "Request", { pending: 0 });
  add("missing", "noParent");
  add("changed", "Edited", "Request", { threadId: "elsewhere" });
  add("array", "List", ["Request"]);
  add("other-stream", "Request");
  add("other-provider", "Request");
  db.exec(
    "UPDATE documents SET stream_id='alternate' WHERE id='other-stream'; UPDATE documents SET provider_id='different' WHERE id='other-provider'",
  );
  const changes = () => db.prepare("SELECT total_changes()").pluck().get();
  const before = changes();
  const { statements, stop } = recordStatements(db);
  expect(near("seed")).toEqual(["ack", "opening"]);
  stop();
  expect(changes()).toEqual(before);
  const details = [...statements]
    .filter(([sql]) => sql.includes("idx_documents_thread_id"))
    .flatMap(([sql, args]) => queryPlan(db, sql, args));
  expect(details).toContainEqual(
    expect.stringMatching(/SEARCH d USING INDEX idx_documents_thread_id .*source_id=. AND <expr>=/),
  );
  expect(details.some((step) => /SCAN d\b|TEMP B-TREE/.test(step))).toBe(false);
  expect(near("ack")).toEqual(["seed"]);
  expect(near("draft")).toEqual([]);
  expect(near("case")).toEqual([]);
  expect(near("other-stream")).toEqual([]);
  db.exec(
    "UPDATE documents SET metadata=json_set(metadata,'$.extra.parent','Thread') WHERE id='ack'",
  );
  expect(near("seed")).toEqual(["opening"]);
  expect(near("ack")).toEqual(["same-topic"]);
});

it("withholds ambiguous or incomplete identities, ignores continuation parts and caps thread reads before filtering", () => {
  const { db, publish, near, add } = fixture();
  publish();
  add("copy", "Request", "First");
  expect(near("ack")).toEqual([]);
  expect(near("seed")).toEqual([]);
  db.exec(`INSERT INTO document_continuations(document_id,provider_id,source_id,stream_id,base_external_id,part,parts)
 VALUES('copy','frame','postbox:first','','seed',2,2)`);
  expect(near("ack")).toEqual(["seed"]);
  expect(near("copy")).toEqual([]);
  for (let n = 0; n < 28; n++) add("spare" + n, "Side" + n);
  expect(near("ack")).toEqual(["seed"]);
  add("overflow", "Other");
  expect(near("ack")).toEqual([]);
  db.prepare("DELETE FROM documents WHERE id='overflow'").run();
  db.prepare(
    "UPDATE documents SET metadata=json_set(metadata,'$.extra.excess',?) WHERE id='spare0'",
  ).run("x".repeat(16384));
  expect(near("ack")).toEqual([]);
});

it("reopens a contextual question using only the opaque reply relation and withdraws it on opt-out or evidence loss", () => {
  const { db, publish, near } = fixture();
  const revision = readKnowledgeSourceRevision(db, "seed")!;
  saveKnowledgeNode(
    db,
    {
      id: "plot",
      kind: "wiki",
      title: "Orchard permit",
      expectedRevision: 0,
      markdown: '<claim id="ask" refs="source:seed">Was the orchard approved?</claim>',
      inputVersions: { "source:seed": revision },
      claims: [
        {
          id: "ask",
          modality: "question",
          epistemicStatus: "unsupported",
          relations: { "source:seed": "context" },
        },
      ],
    },
    1,
  );
  const routes = (excluded: string[] = []) =>
    matchWorldChanges(db, {
      id: "ack",
      revision: readKnowledgeSourceRevision(db, "ack")!,
      tasks: false,
      excluded,
    });
  expect(routes()).toEqual([]);
  publish();
  expect(routes()).toMatchObject([{ nodeId: "plot", reason: "linked_evidence", claimId: "ask" }]);
  expect(routes(["postbox:first"])).toEqual([]);
  db.exec("UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='seed'");
  expect(near("ack")).toEqual([]);
  expect(routes()).toEqual([]);
});
