// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { rmSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createLogger } from "@omnesis/core";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { labFeatureEnabled } from "../../lab/store.js";
import { upsertSourceDocumentProfiles } from "../../data/repositories/SourceDocumentProfileRepository.js";
import { resolveBrainSettings } from "../config.js";
import { cognitionSpendDay, recordCognitionSpend } from "../storage/spend.js";
import { knowledgeCueTicket, prepareKnowledgeCues, publishKnowledgeCues } from "./cue-index.js";
import { KNOWLEDGE_DISCOVERY_POLICY, recordKnowledgeCoverage } from "./discovery.js";
import { KnowledgeUpkeep } from "./engine-upkeep.js";
import { gateOrganizationSources } from "./organization-cohorts.js";
import { relatedOriginals } from "./related-originals.js";
import { replyTicketsCurrent, type ReplyTicket } from "./reply-links.js";
import { pendingReplyProfile } from "./reply-profile-change.js";
import { reconsiderReplyProfile, selectReplyProfileReview } from "./reply-profile-review.js";
import { directKnowledgeSelectionReads } from "./selection-reads.js";
import { KnowledgeService } from "./service.js";
import { queryPlan, recordStatements } from "./test-utils.js";
import { discoveryGateCurrent } from "./work.js";
import { matchWorldChanges } from "./world-routing.js";
import { readKnowledgeSourceRevision } from "./source-revision.js";
import { saveKnowledgeNode } from "./storage.js";
import { directKnowledgeGate } from "./writer.js";
import type Database from "better-sqlite3";

function fixture() {
  const file = join(tmpdir(), "omnesis-test-" + randomUUID() + ".db");
  const db = createFreshTestDatabase(file);
  onTestFinished(() => {
    db.close();
    rmSync(file, { force: true });
  });
  function publish(outputRevision = 0, inReplyToPath = "extra.parent") {
    upsertSourceDocumentProfiles(
      db,
      [
        {
          sourceType: "postbox",
          outputRevision,
          profile: {
            documentTypes: ["email"],
            personRoles: [],
            metadataFields: [],
            messageReply: {
              documentType: "email",
              messageIdPath: "extra.stamp",
              inReplyToPath,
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

function ask(db: Database.Database, expectedRevision = 0) {
  const revision = readKnowledgeSourceRevision(db, "seed")!;
  saveKnowledgeNode(
    db,
    {
      id: "plot",
      kind: "wiki",
      title: "Orchard permit",
      expectedRevision,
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

function gatedAndIndexed(gateFirst = false) {
  const scene = fixture();
  const { db } = scene;
  const gate = (subjectId: string) =>
    recordKnowledgeCoverage(
      db,
      {
        subjectId,
        inputRevision: readKnowledgeSourceRevision(db, subjectId)!,
        phase: "organization",
        policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
        status: "gated",
        reconsiderAt: 9000,
      },
      gateFirst ? 0 : 10,
    );
  if (gateFirst) gate("ack");
  ask(db);
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  if (!gateFirst) gate("ack");
  const due = () =>
    db
      .prepare("SELECT reconsider_at FROM knowledge_discovery_coverage WHERE subject_id='ack'")
      .pluck()
      .get();
  expect(prepareKnowledgeCues(db)).toEqual([]);
  expect(due()).toBe(9000);
  return { ...scene, due, gate };
}

it.each([true, false])(
  "admits the older reply once when the profile arrives last, respecting the budget (gate first %s)",
  async (gateFirst) => {
    const { db, publish, due } = gatedAndIndexed(gateFirst);
    const now = 20;
    const log = createLogger("test:profile-activation");
    let settings = resolveBrainSettings({ budget: { dailyRuns: 1 } });
    const base = {
      db,
      writeGate: directKnowledgeGate(db),
      clock: () => now,
      getSettings: () => settings,
      log,
    };
    const upkeep = new KnowledgeUpkeep(
      {
        ...base,
        service: new KnowledgeService({ ...base, tasksEnabled: () => false }),
        decisions: { getDecision: () => null, log, recordSpend: () => Promise.resolve() },
        selectionReads: directKnowledgeSelectionReads(db),
      },
      () => "review",
    );
    recordCognitionSpend(db, cognitionSpendDay(now), "synthesis", "fixture", {
      promptTokens: 1,
      completionTokens: 1,
    });
    publish(2);
    const first = pendingReplyProfile(db);
    expect(first?.through).toBe(gateFirst ? 0 : 10);
    await upkeep.organization();
    expect(pendingReplyProfile(db)).toEqual(first);
    expect(due()).toBe(9000);
    settings = resolveBrainSettings();
    await upkeep.organization();
    expect(pendingReplyProfile(db)).toBeUndefined();
    const work = () =>
      db.prepare("SELECT subject_id,generation FROM knowledge_work WHERE reason='review'").all();
    expect(work()).toEqual([{ subject_id: "ack", generation: 1 }]);
    expect(due()).toBe(0); // Enqueueing the review does not resolve the reply.

    // A reconnect, a new output revision with the same grammar and a
    // downgrade rejected by the registry cannot wake the reply again.
    publish(2);
    publish(3);
    publish(2, "extra.obsolete");
    expect(pendingReplyProfile(db)).toBeUndefined();
    await upkeep.organization();
    expect(work()).toEqual([{ subject_id: "ack", generation: 1 }]);
  },
);

it("fences a profile replacement and restoration at the same version and timestamp", () => {
  const { db, publish, due } = gatedAndIndexed();
  publish(2);
  const before = selectReplyProfileReview(db, pendingReplyProfile(db)!, []);
  expect(before.replies).toMatchObject([{ id: "ack", parent: "seed", node: "plot" }]);
  publish(2, "extra.previous");
  publish(2);
  reconsiderReplyProfile(db, before, []);
  expect(due()).toBe(9000);
  const current = selectReplyProfileReview(db, pendingReplyProfile(db)!, []);
  reconsiderReplyProfile(db, current, []);
  expect(due()).toBe(0);
  expect(pendingReplyProfile(db)).toBeUndefined();
});

it.each([false, true])(
  "refreshes a stale profile review once when the linked page is resaved (gate first %s)",
  (gateFirst) => {
    const { db, publish, due } = gatedAndIndexed(gateFirst);
    publish();
    const first = selectReplyProfileReview(db, pendingReplyProfile(db)!, []);
    expect(first.replies).toHaveLength(1);
    ask(db, 1);
    reconsiderReplyProfile(db, first, []);
    expect(due()).toBe(9000);
    const refresh = pendingReplyProfile(db);
    expect(refresh?.through).toBe(first.change.through);
    expect(refresh?.token).not.toBe(first.change.token);
    // A stale submit cannot consume the replacement marker.
    reconsiderReplyProfile(db, first, []);
    expect(pendingReplyProfile(db)).toEqual(refresh);
    reconsiderReplyProfile(db, selectReplyProfileReview(db, refresh!, []), []);
    expect(due()).toBe(0);
    expect(pendingReplyProfile(db)).toBeUndefined();
  },
);

it("does not let a page being resaved on every tick block later profile changes", () => {
  const { db, publish, due } = gatedAndIndexed();
  publish();
  for (const revision of [1, 2]) {
    const before = selectReplyProfileReview(db, pendingReplyProfile(db)!, []);
    ask(db, revision);
    reconsiderReplyProfile(db, before, []);
  }
  expect(pendingReplyProfile(db)).toBeUndefined();
  expect(due()).toBe(9000);
});

it.each(["excluded", "removed", "deleted", "duplicate", "admitted", "retired"])(
  "drops a stale reply activation on the writer after %s",
  (mode) => {
    const { db, publish, add, due } = gatedAndIndexed();
    publish();
    const change = pendingReplyProfile(db)!;
    expect(selectReplyProfileReview(db, change, ["postbox"]).replies).toEqual([]);
    expect(selectReplyProfileReview(db, change, ["postbox:first"]).replies).toEqual([]);
    const snapshot = selectReplyProfileReview(db, change, []);
    expect(snapshot.replies).toHaveLength(1);
    if (mode === "removed")
      db.exec("INSERT INTO removed_sources(id,removed_at) VALUES('postbox:first',30)");
    if (mode === "deleted")
      db.exec("UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='seed'");
    if (mode === "duplicate") add("other", "Request");
    if (mode === "admitted")
      db.exec("UPDATE knowledge_discovery_coverage SET reconsider_at=5000 WHERE subject_id='ack'");
    if (mode === "retired")
      db.exec(
        "UPDATE knowledge_nodes SET revision=revision+1,validity='stale',fields_json=json_set(fields_json,'$.withdrawn',1) WHERE id='plot'",
      );
    reconsiderReplyProfile(db, snapshot, mode === "excluded" ? ["postbox:first"] : []);
    expect(due()).toBe(mode === "admitted" ? 5000 : 9000);
    expect(pendingReplyProfile(db)).toBeUndefined();
  },
);

it("accelerates at most two replies and never revisits a decision made after publication", () => {
  const { db, publish, add, gate } = gatedAndIndexed();
  for (const id of ["reply-a", "reply-b"]) {
    add(id, id, "Request");
    gate(id);
  }
  publish();
  add("reply-c", "third", "Request");
  gate("reply-c");
  db.exec("UPDATE knowledge_discovery_coverage SET reviewed_at=11 WHERE subject_id='reply-c'");
  const result = selectReplyProfileReview(db, pendingReplyProfile(db)!, []);
  expect(result.replies.map((r) => r.id)).toEqual(["reply-b", "reply-a"]);
  reconsiderReplyProfile(db, result, []);
  expect(pendingReplyProfile(db)).toBeUndefined();
  expect(
    db
      .prepare(
        "SELECT subject_id FROM knowledge_discovery_coverage WHERE reconsider_at=0 ORDER BY subject_id",
      )
      .pluck()
      .all(),
  ).toEqual(["reply-a", "reply-b"]);
});

it("bounds the late profile lookup before unrelated sources are filtered", () => {
  const { db, publish, add, gate, due } = gatedAndIndexed();
  for (let i = 0; i < 160; i++) {
    const key = "outside-" + i;
    add(key, key, undefined, {}, "unrelated:first");
    gate(key);
  }
  const { statements, stop } = recordStatements(db);
  publish();
  const change = pendingReplyProfile(db)!;
  const result = selectReplyProfileReview(db, change, []);
  expect(result.replies).toEqual([]);
  reconsiderReplyProfile(db, result, []);
  stop();
  expect(pendingReplyProfile(db)).toBeUndefined();
  expect(due()).toBe(9000);
  const reads = [...statements].filter(([sql]) =>
    sql.includes("INDEXED BY knowledge_coverage_organization"),
  );
  expect(reads).toHaveLength(2);
  for (const [sql, params] of reads) {
    const steps = queryPlan(db, sql, params);
    expect(steps).toContainEqual(expect.stringMatching(/SEARCH .*knowledge_coverage_organization/));
    expect(steps.some((s) => /SCAN (knowledge_discovery_coverage|d)\b|TEMP B-TREE/.test(s))).toBe(
      false,
    );
  }
});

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
      replyTickets: new Map<string, ReplyTicket>(),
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

it("charges rendered message checks to the same cohort budget as thread lookups", async () => {
  const { db, publish, add } = fixture();
  publish();
  const reads = directKnowledgeSelectionReads(db);
  const tickets = new Map<string, ReplyTicket>();
  const render = db.prepare(
    `UPDATE documents SET content='# '||title||char(10)||'**Team:** office'||char(10)||'---'||char(10)||'Approved.',content_hash='framed-'||id WHERE id=?`,
  );
  // Eight decisions, each with a declaration check, a seed probe and seven envelopes.
  for (let group = 0; group < 8; group++) {
    const threadId = "batch-" + group;
    for (let i = 0; i < 7; i++) add(threadId + i, "key-" + i, undefined, { threadId });
    const id = threadId + "0";
    render.run(id);
    const { replyTicket } = await reads.knowledgeMatchChanges({
      id,
      revision: readKnowledgeSourceRevision(db, id)!,
      tasks: false,
      excluded: [],
    });
    expect(replyTicket).toMatchObject({ declared: true });
    tickets.set(id, replyTicket!);
  }
  const ids = [...tickets.keys()];
  expect(replyTicketsCurrent(db, ids, tickets)).toBe(true);
  add("extra", "another", undefined, { threadId: "batch-7" });
  expect(replyTicketsCurrent(db, ids.slice(-1), tickets)).toBe(true);
  expect(replyTicketsCurrent(db, ids, tickets)).toBe(false);
});

it("keeps a reply review pending across an identical save between cue selection and publication", () => {
  const { db, publish } = fixture();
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
  const deadline = db
    .prepare("SELECT reconsider_at FROM knowledge_discovery_coverage WHERE subject_id='ack'")
    .pluck();
  ask(db);
  const prepared = prepareKnowledgeCues(db);
  expect(prepared.flatMap((update) => update.replies ?? [])).toMatchObject([
    { id: "ack", pageRevision: 1 },
  ]);
  ask(db, 1);
  // The title, claim, supporting revision and meaning stayed the same.
  // The ticket is unchanged, but its prepared reply is revision-specific.
  expect(prepareKnowledgeCues(db)[0]?.ticket).toBe(prepared[0]?.ticket);
  expect(publishKnowledgeCues(db, prepared)).toBe(0);
  expect(deadline.get()).toBe(123);
  expect(knowledgeCueTicket(db)).toBeNull();
  const current = prepareKnowledgeCues(db);
  expect(current.flatMap((update) => update.replies ?? [])).toMatchObject([
    { id: "ack", pageRevision: 2 },
  ]);
  expect(publishKnowledgeCues(db, current)).toBe(1);
  expect(deadline.get()).toBe(0);
  expect(publishKnowledgeCues(db, current)).toBe(0);
  expect(prepareKnowledgeCues(db)).toEqual([]);
});

it.each(["open", "duplicate", "draft", "large", "ambiguous", "profile", "excluded"])(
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
    const excluded = mode === "excluded" ? ["postbox:first"] : [];
    expect(prepareKnowledgeCues(db, excluded).some((u) => u.replies)).toBe(mode === "open");
    publishKnowledgeCues(db, updates, excluded);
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
