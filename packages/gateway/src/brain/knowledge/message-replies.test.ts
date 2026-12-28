// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { rmSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { labFeatureEnabled } from "../../lab/store.js";
import { upsertSourceDocumentProfiles } from "../../data/repositories/SourceDocumentProfileRepository.js";
import { knowledgeCueTicket, prepareKnowledgeCues, publishKnowledgeCues } from "./cue-index.js";
import { KNOWLEDGE_DISCOVERY_POLICY, recordKnowledgeCoverage } from "./discovery.js";
import { gateOrganizationSources } from "./organization-cohorts.js";
import { relatedOriginals } from "./related-originals.js";
import { replyTicketsCurrent } from "./reply-links.js";
import { directKnowledgeSelectionReads } from "./selection-reads.js";
import { queryPlan, recordStatements } from "./test-utils.js";
import { discoveryGateCurrent } from "./work.js";
import { matchWorldChanges } from "./world-routing.js";
import { readKnowledgeSourceRevision } from "./source-revision.js";
import { saveKnowledgeNode } from "./storage.js";
import type Database from "better-sqlite3";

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

it("treats reciprocal and self references as ambiguous in both navigation and settlement", () => {
  const { db, publish, add, near } = fixture();
  publish();
  add("left", "Left", "Right");
  add("right", "Right", "Left");
  add("self", "Self", "Self");
  const ids = ["left", "right", "self"];
  for (const id of ids) expect(near(id)).toEqual([]);
  expect(replyTicketsCurrent(db, ids)).toBe(true);
});

function ask(db: Database.Database) {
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
}

it.each(["profile", "seed", "ack"])(
  "keeps a negative discovery and cohort decision open when a newly visible parent changes the route (%s)",
  async (change) => {
    const { db, publish, add } = fixture();
    if (change !== "profile") {
      publish();
      db.prepare(
        "UPDATE documents SET metadata=json_set(metadata,'$.extra.pending',1) WHERE id=?",
      ).run(change);
    }
    ask(db);
    publishKnowledgeCues(db, prepareKnowledgeCues(db));
    const revision = readKnowledgeSourceRevision(db, "ack")!;
    recordKnowledgeCoverage(
      db,
      {
        subjectId: "ack",
        inputRevision: revision,
        phase: "organization",
        policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
        status: "considered",
      },
      1,
    );
    const tasks = labFeatureEnabled(db, "tasks");
    const match = (excluded: string[] = []) =>
      directKnowledgeSelectionReads(db).knowledgeMatchChanges({
        id: "ack",
        revision,
        tasks,
        excluded,
      });
    const before = await match();
    expect(before).toEqual({ matches: [], replyTicket: null });
    const gate = {
      sourceVersions: { ack: revision },
      tasksEnabled: tasks,
      cueTicket: knowledgeCueTicket(db)!,
      replyTickets: new Map<string, string>(),
    };
    expect(discoveryGateCurrent(db, gate, ["ack"])).toBe(true);
    if (change === "profile") publish();
    else
      db.prepare(
        "UPDATE documents SET metadata=json_remove(metadata,'$.extra.pending') WHERE id=?",
      ).run(change);

    expect(readKnowledgeSourceRevision(db, "ack")).toBe(revision);
    expect(knowledgeCueTicket(db)).toBe(gate.cueTicket);
    expect(discoveryGateCurrent(db, gate, ["ack"])).toBe(false);
    expect(gateOrganizationSources(db, gate, 2)).toBeNull();
    expect(
      db
        .prepare("SELECT status FROM knowledge_discovery_coverage WHERE subject_id='ack'")
        .pluck()
        .get(),
    ).toBe("considered");
    const after = await match();
    expect(after.matches).toMatchObject([{ nodeId: "plot", reason: "linked_evidence" }]);
    expect(after.replyTicket).not.toBeNull();
    expect((await match(["postbox"])).replyTicket).toBeNull();
    gate.replyTickets.set("ack", after.replyTicket!);
    publish();
    add("other", "Request", undefined, {}, "postbox:second");
    expect(discoveryGateCurrent(db, gate, ["ack"])).toBe(true);
    add("duplicate", "Request");
    expect(discoveryGateCurrent(db, gate, ["ack"])).toBe(false);
  },
);

it("shares one bounded header budget across a cohort and never treats exhaustion as no parent", () => {
  const { db, publish, add } = fixture();
  const ids = Array.from({ length: 100 }, (_, n) => {
    const id = "item-" + n;
    add(id, id, undefined, { threadId: "group-" + Math.floor(n / 25) });
    return id;
  });
  const { statements, stop } = recordStatements(db);
  expect(replyTicketsCurrent(db, ids)).toBe(true);
  expect([...statements.keys()].some((sql) => sql.includes("FROM documents d INDEXED BY"))).toBe(
    false,
  );
  publish();
  // Fifty members fit by sharing two resolved threads. Four independent
  // threads exceed the budget and must leave the whole batch eligible.
  expect(replyTicketsCurrent(db, ids.slice(0, 50))).toBe(true);
  expect(replyTicketsCurrent(db, ids)).toBe(false);
  stop();
  const reads = [...statements].filter(([sql]) =>
    sql.includes("INDEXED BY idx_documents_thread_id"),
  );
  expect(reads.length).toBeGreaterThan(0);
  for (const [sql, args] of reads) {
    expect(sql).toContain("LIMIT");
    expect(queryPlan(db, sql, args)).toContainEqual(
      expect.stringMatching(
        /SEARCH d USING (?:COVERING )?INDEX idx_documents_thread_id .*source_id=. AND <expr>=/,
      ),
    );
  }
});

it.each(["open", "duplicate", "draft", "large", "ambiguous", "profile"])(
  "only advances a screened exact reply under a current, small profile match (%s)",
  (mode) => {
    const { db, publish, add, near } = fixture();
    publish();
    recordKnowledgeCoverage(
      db,
      {
        subjectId: "ack",
        inputRevision: readKnowledgeSourceRevision(db, "ack")!,
        phase: "organization",
        policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
        status: "gated",
        reconsiderAt: 123,
      },
      0,
    );
    ask(db);
    const updates = prepareKnowledgeCues(db);
    expect(updates.flatMap((u) => u.replies ?? [])).toMatchObject([
      { id: "ack", parent: "seed", via: "profile" },
    ]);
    expect(prepareKnowledgeCues(db, ["postbox:first"]).some((u) => u.replies)).toBe(false);
    switch (mode) {
      case "duplicate":
        add("other", "Reply", "Request");
        break;
      case "draft":
        db.exec(
          "UPDATE documents SET metadata=json_set(metadata,'$.extra.pending',1) WHERE id='ack'",
        );
        break;
      case "large":
        for (let i = 0; i < 6; i++) add("fill-" + i, "fill-" + i);
        expect(near("ack")).toEqual(["seed"]);
        break;
      case "ambiguous":
        add("twin", "Request");
        break;
      case "profile":
        db.exec("DELETE FROM source_document_profiles");
        break;
    }
    expect(prepareKnowledgeCues(db).some((u) => u.replies)).toBe(mode === "open");
    publishKnowledgeCues(db, updates);
    expect(
      db
        .prepare("SELECT reconsider_at FROM knowledge_discovery_coverage WHERE subject_id='ack'")
        .pluck()
        .get(),
    ).toBe(mode === "open" ? 0 : 123);
  },
);

it("reopens a contextual question using only the opaque reply relation and withdraws it on opt-out or evidence loss", () => {
  const { db, publish, near } = fixture();
  ask(db);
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
