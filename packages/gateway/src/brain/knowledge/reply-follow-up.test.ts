// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { rmSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createLogger, type DecisionCapability } from "@omnesis/core";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { upsertSourceDocumentProfiles } from "../../data/repositories/SourceDocumentProfileRepository.js";
import { resolveBrainSettings } from "../config.js";
import { prepareKnowledgeCues, publishKnowledgeCues } from "./cue-index.js";
import { KnowledgeEngine } from "./engine.js";
import { buildKnowledgeTools } from "./tools.js";
import { replyTicket, replyTicketsCurrent } from "./reply-links.js";
import { KnowledgeService } from "./service.js";
import { queryPlan, recordStatements } from "./test-utils.js";
import { withReplyComparison } from "./reply-follow-up.js";
import { enqueueKnowledgeWork } from "./work.js";
import { recordKnowledgeDiscoveryTargets } from "./work-lifecycle.js";
import { matchWorldChanges } from "./world-routing.js";
import { readKnowledgeSourceRevision } from "./source-revision.js";
import { saveKnowledgeNode } from "./storage.js";
import { directKnowledgeGate } from "./writer.js";
import type Database from "better-sqlite3";

function ask(db: Database.Database, expectedRevision: number, parent: string, id = "plot") {
  const revision = readKnowledgeSourceRevision(db, parent)!;
  const ref = `source:${parent}`;
  saveKnowledgeNode(
    db,
    {
      id,
      kind: "wiki",
      title: "Orchard permit",
      expectedRevision,
      markdown: `<claim id="ask" refs="${ref}">Was the orchard permit approved?</claim>`,
      inputVersions: { [ref]: revision },
      claims: [
        {
          id: "ask",
          modality: "question",
          epistemicStatus: "unsupported",
          relations: { [ref]: "context" },
        },
      ],
    },
    1,
  );
}

type Layout = "bare" | "spaced" | "compact";
function startThread(decision: string, layout: Layout = "bare", subject = "Access") {
  const file = join(tmpdir(), "omnesis-test-" + randomUUID() + ".db");
  const db = createFreshTestDatabase(file);
  onTestFinished(() => {
    db.close();
    rmSync(file, { force: true });
  });
  upsertSourceDocumentProfiles(
    db,
    [
      {
        sourceType: "postbox",
        outputRevision: 0,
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
  const insert =
    db.prepare(`INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,metadata,source_created_at,source_updated_at,ingested_at,updated_at)
 VALUES (?1,'frame','postbox:first',?1,?2,?3,?1,?4,?5,?5,?5,?5)`);
  const add = (
    id: string,
    stamp: string,
    parent?: string,
    title = "Access",
    body = "Another",
    date = "2026-04-12T14:00:00Z",
  ) =>
    insert.run({
      1: id,
      2: title,
      3: body,
      4: JSON.stringify({ documentType: "email", extra: { threadId: "same", stamp, parent } }),
      5: date,
    });
  const messages = [
    ["opening", "First", undefined, subject, "Can the orchard be used this fall?"],
    ["seed", "Request", "First", "Re: " + subject, "I'll check with the grounds team."],
    ["ack", "Reply", "Request", "Re: " + subject, decision],
  ] as const;
  for (const [i, [id, stamp, parent, title, content]] of messages.entries()) {
    const date = "2026-04-12T" + (10 + i) + ":00:00Z";
    const lines = [
      "# " + title,
      "",
      "**From:** office@example.org",
      "**To:** reader@example.org",
      "**Cc:** caretaker@example.org",
      "**Date:** " + date,
      "",
      "---",
      "",
      content,
    ];
    const rendered =
      layout === "bare"
        ? content
        : (layout === "spaced" ? lines : lines.filter(Boolean)).join("\n");
    add(id, stamp, parent, title, rendered, date);
  }
  ask(db, 0, "opening");
  return { db, add };
}
function followUp(decision = "Approved.", layout: Layout = "bare", subject?: string) {
  const scene = startThread(decision, layout, subject);
  const { db } = scene;
  function match(id = "ack", excluded: string[] = []) {
    return matchWorldChanges(db, {
      id,
      revision: readKnowledgeSourceRevision(db, id)!,
      tasks: false,
      excluded,
    });
  }
  function save(sourceId: string, routes: ReturnType<typeof match>) {
    recordKnowledgeDiscoveryTargets(
      db,
      {
        sourceId,
        sourceRevision: readKnowledgeSourceRevision(db, sourceId)!,
        nodeIds: ["plot"],
        routes,
      },
      5,
    );
  }
  // The first response was checked against the original question. The
  // reviewer explicitly reported that more evidence was needed.
  const first = match("seed");
  expect(first).toMatchObject([{ nodeId: "plot", claimId: "ask", reason: "linked_evidence" }]);
  save("seed", first);
  ask(db, 1, "opening");
  db.exec(
    "UPDATE knowledge_routing_hints SET disposition='defer',basis='insufficient_evidence',result_revision=2 WHERE source_id='seed'",
  );
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  return { ...scene, match, save };
}

const replies = [
  "Approved.",
  "No.",
  "Yes!",
  "Declined.",
  "Confirmado.",
  "Refusée.",
  "Genehmigt.",
  "確認済",
];
it.each(
  (["bare", "spaced", "compact"] as const).flatMap((layout) =>
    replies.map((decision) => ({ layout, decision })),
  ),
)(
  "routes a short follow-up to one explicitly deferred question ($layout, $decision)",
  ({ layout, decision }) => {
    const { db, match, save } = followUp(decision, layout);
    const routed = match();
    expect(routed).toMatchObject([
      { nodeId: "plot", claimId: "ask", revision: 2, reason: "open_question" },
    ]);
    save("ack", routed);
    expect(
      db
        .prepare(
          "SELECT source_id,claim_id,disposition FROM knowledge_routing_hints WHERE source_id='ack'",
        )
        .all(),
    ).toEqual([{ source_id: "ack", claim_id: "ask", disposition: null }]);
    expect(
      db
        .prepare("SELECT target_id,relation FROM knowledge_dependencies WHERE node_id='plot'")
        .all(),
    ).toEqual([{ target_id: "opening", relation: "context" }]);
  },
);

it.each([
  "",
  "Thanks!",
  "Yes?",
  "Approved £325.",
  "Approved for another event.",
  "Re: GH412",
  "Approved.\n> Was it approved?",
  "Approved.\0 for something else",
  "Approved." + " ".repeat(4100) + "No.",
])("does not extend an unresolved question from an ambiguous reply (case %#)", (decision) => {
  expect(followUp(decision).match()).toEqual([]);
});

it.each([
  "DELETE FROM knowledge_routing_hints",
  "INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason) SELECT source_id,source_revision,node_id,node_revision,'second',reason FROM knowledge_routing_hints",
  "UPDATE knowledge_nodes SET fields_json=json_object('note',hex(zeroblob(8192))) WHERE id='plot'",
  "UPDATE knowledge_routing_hints SET basis='unexplained_review'",
  "UPDATE knowledge_routing_hints SET reason='open_question'",
  "UPDATE knowledge_routing_hints SET disposition='preserve', basis='different_scope'",
  "UPDATE knowledge_routing_hints SET result_revision=1",
  "UPDATE documents SET content_hash='edited' WHERE id='seed'",
  "UPDATE documents SET content_hash='edited' WHERE id='opening'",
  "UPDATE documents SET title='Re: Another' WHERE id='ack'",
  "UPDATE documents SET title='Re: Another' WHERE id='seed'",
  "UPDATE documents SET source_created_at='2026-04-12T09:00:00Z' WHERE id='ack'",
  "UPDATE documents SET source_created_at='2026-04-12T12:00:00Z' WHERE id='seed'",
  "UPDATE documents SET source_updated_at='2026-04-13T00:00:00Z' WHERE id='opening'",
  "UPDATE documents SET metadata=json_set(metadata,'$.extra.pending',1) WHERE id='seed'",
  "UPDATE documents SET metadata=json_set(metadata,'$.extra.parent','Reply') WHERE id='opening'",
  "UPDATE documents SET metadata=json_set(metadata,'$.extra.parent','Unknown') WHERE id='opening'",
  "UPDATE documents SET stream_id='moved' WHERE id='opening'",
  "UPDATE documents SET content='Can we bring snacks?' WHERE id='seed'",
  "UPDATE documents SET content='Checking on WFD421.' WHERE id='seed'",
  "UPDATE documents SET content=' ' WHERE id='seed'",
  "UPDATE documents SET metadata=json_set(metadata,'$.extra.parent','First') WHERE id='seed'; UPDATE documents SET metadata=json_set(metadata,'$.extra.stamp','First') WHERE id='ack'",
  "INSERT INTO document_links(source_doc_id,link_type,raw_target,normalized_target,target_doc_id,created_at) VALUES('opening','replies-to','seed','seed','seed','2026-04-12')",
  "UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='seed'",
  "UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='opening'",
  "UPDATE knowledge_claims SET valid_until=10 WHERE node_id='plot'",
  "UPDATE knowledge_nodes SET validity='stale' WHERE id='plot'",
  "UPDATE knowledge_nodes SET fields_json='{\"withdrawn\":true}' WHERE id='plot'",
  "DELETE FROM source_document_profiles",
  "INSERT INTO removed_sources(id,removed_at) VALUES('postbox:first',10)",
  "INSERT INTO removed_documents(provider_id,source_id,external_id,removed_at) VALUES('frame','postbox:first','opening',10)",
  "INSERT INTO removed_documents(provider_id,source_id,external_id,removed_at) VALUES('frame','postbox:first','seed',10)",
  "UPDATE documents SET content='Is it permitted? And are chairs included?' WHERE id='opening'",
  "INSERT INTO document_continuations(document_id,provider_id,source_id,stream_id,base_external_id,part,parts) VALUES('ack','frame','postbox:first','','ack',1,2)",
  "INSERT INTO document_links(source_doc_id,link_type,raw_target,normalized_target,created_at) VALUES('seed','replies-to','other','other','2026-04-12')",
])("withholds the question on changed or ambiguous context (case %#)", (change) => {
  const { db, match } = followUp();
  db.exec(change);
  expect(match()).toEqual([]);
});

it("keeps a competing thread or an exclusion out of the follow-up", () => {
  const { match, add } = followUp();
  expect(match("ack", ["postbox"])).toEqual([]);
  add("branch", "Another", "Request");
  expect(match()).toEqual([]);
});

it("skips a last reply already in a wiki claim, including a claim published during selection", () => {
  const { db, match, save } = followUp();
  const prior = match();
  expect(prior).toHaveLength(1);
  ask(db, 0, "ack", "already");
  expect(match()).toEqual([]);
  expect(() => save("ack", prior)).toThrow("earlier reply changed");
});

it("keeps a deferred question ahead of a low discovery score without changing read authority", async () => {
  const { db } = startThread("Approved.", "spaced", "Orchard permit");
  const settings = resolveBrainSettings({ bootstrap: { enabled: false }, derivationBarrier: "0s" });
  const log = createLogger("test:reply-review");
  let now = 100;
  const base = {
    db,
    writeGate: directKnowledgeGate(db),
    getSettings: () => settings,
    clock: () => now,
    log,
  };
  const service = new KnowledgeService({ ...base, tasksEnabled: () => false });
  const decision: DecisionCapability = {
    modelId: "scripted",
    dispose() {},
    async decide() {
      return { model: "scripted", answers: { discovery: { type: "score", score: 0 } } };
    },
  };
  const engine = new KnowledgeEngine({
    ...base,
    service,
    decisions: { getDecision: () => decision, log, recordSpend: async () => {} },
  });
  async function review(id: string) {
    db.exec("DELETE FROM knowledge_changes");
    const work = enqueueKnowledgeWork(
      db,
      {
        id: "inspect-" + id,
        reason: "discovery",
        subjectKind: "source",
        subjectId: id,
        inputRevision: readKnowledgeSourceRevision(db, id)!,
        tier: "immediate",
        dueAt: now,
      },
      now,
    );
    await engine.tick();
    const batch = db
      .prepare<[string], { batchId: string; runId: string }>(
        "SELECT b.id batchId,b.run_id runId FROM knowledge_batches b JOIN knowledge_work w ON w.batch_id=b.id WHERE w.id=?",
      )
      .get(work.id)!;
    expect(batch).toBeDefined();
    const item = (await engine.next(batch.batchId, batch.runId)).items.find(
      (i) => i.source?.id === id,
    )!;
    expect(item).toBeDefined();
    await engine.completeSource(batch.batchId, batch.runId, item.id, item.inputFingerprint);
    const tools = buildKnowledgeTools(service, { ...batch, engine });
    const call = (name: string, args: unknown = {}) =>
      tools.find((t) => t.name === name)!.invoke(args, { sessionId: "test", messageId: "test" });
    return { call, batch };
  }
  const first = await review("seed");
  expect(await first.call("knowledge_next_frontier")).toMatchObject({
    data: {
      items: [
        {
          id: "plot",
          reconciliation: [{ claimId: "ask", sourceId: "seed", reason: "linked_evidence" }],
        },
      ],
    },
  });
  await first.call("knowledge_fetch", { id: "plot", editing: true });
  await first.call("knowledge_list", { kind: "wiki" });
  await first.call("knowledge_reference", { ref: "source:seed" });
  now++;
  const saved = await first.call("knowledge_edit", {
    node: { id: "plot", edits: [] },
    reviewedClaimIds: ["ask"],
    reconciliationReasons: [{ claimId: "ask", sourceId: "seed", reason: "insufficient_evidence" }],
    placementAssessment: { status: "standalone", reason: "One open permit question." },
  });
  expect(saved, JSON.stringify(saved)).toMatchObject({ kind: "structured" });
  expect((await engine.next(first.batch.batchId, first.batch.runId)).done).toBe(true);
  now++;
  const last = await review("ack");
  const packet = await last.call("knowledge_next_frontier");
  expect(packet).toMatchObject({
    data: {
      items: [
        {
          id: "plot",
          reconciliation: [{ claimId: "ask", sourceId: "ack", reason: "open_question" }],
          replyCheck: { claimId: "ask", ref: ["source:opening", "source:seed", "source:ack"] },
        },
      ],
    },
  });
  // The pointer to the intervening reply neither counts as a read nor
  // changes the mandatory pair or the page's input versions.
  const view = await engine.next(last.batch.batchId, last.batch.runId);
  const page = view.items.find((i) => i.id === "plot")!;
  expect(page.inputVersions).not.toHaveProperty("source:seed");
  expect(withReplyComparison(db, view, [], JSON.stringify(view).length)).toBe(view);
  expect(withReplyComparison(db, view, ["postbox"], 100000)).toBe(view);
  await last.call("knowledge_fetch", { id: "plot", editing: true });
  const unchanged = await last.call("knowledge_edit", {
    node: { id: "plot", edits: [] },
    reviewedClaimIds: ["ask"],
    reconciliationReasons: [{ claimId: "ask", sourceId: "ack", reason: "insufficient_evidence" }],
  });
  expect(unchanged).toMatchObject({
    kind: "error",
    message: expect.stringContaining("knowledge_reference"),
  });
  db.exec("UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='seed'");
  expect(withReplyComparison(db, view, [], 100000)).toBe(view);
});

it("gives an independent question on the intervening message priority even if it arrives during matching", () => {
  const { db, match, save } = followUp("Approved.", "bare", "Orchard permit");
  const prior = match();
  expect(prior).toHaveLength(1);
  ask(db, 0, "seed", "other");
  expect(match()).toMatchObject([
    { nodeId: "other", claimId: "ask", reason: "linked_evidence" },
    { nodeId: "plot", claimId: "ask", reason: "possible_reply" },
  ]);
  expect(() => save("ack", prior)).toThrow("earlier reply changed");
});

it("keeps the reviewed question when two pages tie on subject alone", () => {
  const { db, match, add } = followUp("Approved.", "bare", "Orchard permit");
  add("parallel", "Separate");
  db.exec(
    "UPDATE documents SET metadata=json_set(metadata,'$.extra.threadId','another') WHERE id='parallel'",
  );
  ask(db, 0, "parallel", "other");
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  expect(match()).toMatchObject([{ nodeId: "plot", claimId: "ask", reason: "open_question" }]);
  db.exec("DELETE FROM knowledge_routing_hints");
  expect(match()).toEqual([]);
});

it.each([
  "UPDATE knowledge_routing_hints SET basis='unexplained_review'",
  "UPDATE documents SET content_hash='changed' WHERE id='seed'",
  "UPDATE documents SET metadata=json_set(metadata,'$.extra.parent','other') WHERE id='seed'",
  "UPDATE documents SET stream_id='moved' WHERE id='opening'",
  "DELETE FROM source_document_profiles",
])(
  "rechecks the reviewed pair at gate and target commit despite an unchanged last message (case %#)",
  (change) => {
    const { db, match, save } = followUp();
    const routes = match();
    const generation = readKnowledgeSourceRevision(db, "ack");
    const before = new Map([["ack", replyTicket(db, "ack")!]]);
    expect(replyTicketsCurrent(db, ["ack"], before)).toBe(true);
    db.exec(change);
    expect(readKnowledgeSourceRevision(db, "ack")).toBe(generation);
    expect(replyTicketsCurrent(db, ["ack"], before)).toBe(false);
    expect(() => save("ack", routes)).toThrow("earlier reply changed");
    expect(
      db.prepare("SELECT 1 FROM knowledge_discovery_targets WHERE source_id='ack'").get(),
    ).toBeUndefined();
  },
);

it("checks only indexed keys at commit, with no message bodies or additional stored relation", () => {
  const { db, match, save } = followUp();
  const prior = match();
  const { statements, stop } = recordStatements(db);
  save("ack", prior);
  stop();
  const reads = [...statements].filter(([sql]) => /^\s*SELECT/i.test(sql));
  expect(reads.some(([sql]) => /\b(?:content|markdown|plain_text)\b/.test(sql))).toBe(false);
  const plan = reads.flatMap(([sql, args]) => queryPlan(db, sql, args));
  expect(
    plan.some((step) => /SCAN (?:d|knowledge_|documents|document_links)|TEMP B-TREE/.test(step)),
  ).toBe(false);
  expect(plan).toContainEqual(
    expect.stringMatching(
      /SEARCH knowledge_routing_hints USING PRIMARY KEY .*source_id=\? AND source_revision=/,
    ),
  );
  expect(db.prepare("SELECT count(*) FROM knowledge_discovery_targets").pluck().get()).toBe(2);
});

it.each(["bare", "spaced", "compact"] as const)(
  "recovers a deferred question even when the exact subject yields an advisory hint (%s)",
  (layout) => {
    for (const answer of ["No.", "Approved."]) {
      const { db, match } = followUp(answer, layout, "Orchard permit");
      expect(match()).toMatchObject([{ nodeId: "plot", claimId: "ask", reason: "open_question" }]);
      db.exec("DELETE FROM knowledge_routing_hints");
      expect(match().map((m) => m.reason)).toEqual(answer === "No." ? [] : ["possible_reply"]);
    }
  },
);
