// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "@omnesis/core";
import { ProviderId, SourceId } from "@omnesis/types";
import { expect, it, onTestFinished } from "vitest";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { tombstoneDocuments } from "../../data/repositories/DocumentRepository.js";
import { directWriteGate } from "../../write-gate.js";
import { resolveBrainSettings } from "../config.js";
import { OPEN_LOOP_PROVIDER_ID, OPEN_LOOP_SOURCE_ID } from "../open-loop-source/source-meta.js";
import { createOpenLoopMirror } from "../runtime/mirror.js";
import { createBrainSourceFence } from "../source-exclusion.js";
import {
  appendOpenLoopLedger,
  createOpenLoop,
  deleteOpenLoop,
  getOpenLoop,
  updateOpenLoop,
} from "../storage/open-loops.js";
import { createKnowledgeMirror } from "./mirror.js";
import { KnowledgeService, type KnowledgeProposal } from "./service.js";
import { KNOWLEDGE_SOURCE_ID } from "./source-meta.js";
import { prepareKnowledgeEvidenceRevision } from "./storage-source-fence.js";
import { getKnowledgeNode } from "./storage-read.js";

async function fixture() {
  const path = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  const db = createFreshTestDatabase(path);
  onTestFinished(() => {
    db.close();
    for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(path + suffix, { force: true });
  });
  const writeGate = { ...directWriteGate(db) };
  const log = createLogger("knowledge-test");
  const clock = () => 10;
  const taskMirror = createOpenLoopMirror({ db, writeGate, log });
  const service = new KnowledgeService({
    db,
    writeGate,
    log,
    clock,
    tasksEnabled: () => true,
    getSettings: () => resolveBrainSettings(),
    mirror: createKnowledgeMirror({ db, clock, writeGate }),
  });
  const at = new Date(1).toISOString();
  await writeGate.upsertDocuments([
    {
      providerId: ProviderId("test"),
      sourceId: SourceId("notes"),
      externalId: "receipt",
      title: "Index proof",
      content: "Check the printed index before binding.",
      contentHash: "v1",
      metadata: { documentType: "note" },
      sourceCreatedAt: at,
      sourceUpdatedAt: at,
    },
  ]);
  const original = db
    .prepare<[], { id: string }>("SELECT id FROM documents WHERE source_id='notes'")
    .get()!.id;
  const id = "index-proof";
  createOpenLoop(
    db,
    {
      id,
      createdByRun: "seed",
      title: "Review index",
      description: "Read the index.",
      confidence: 0.75,
      importance: 0.5,
      docs: [original],
    },
    clock(),
  );
  appendOpenLoopLedger(db, id, { runId: "seed", note: "First proof received." }, clock());
  await taskMirror.refresh(id);
  const proposal: KnowledgeProposal = {
    id,
    ownerId: id,
    kind: "loop",
    title: "Check the printed index",
    markdown: `<claim id="proof" refs="source:${original}">Check the printed index before binding.</claim>`,
    expectedRevision: 0,
    inputVersions: { [`source:${original}`]: prepareKnowledgeEvidenceRevision(db)(original)! },
  };
  const document = (source: string = OPEN_LOOP_SOURCE_ID) =>
    db
      .prepare<[string, string], { id: string; title: string; content: string }>(
        "SELECT id,title,content FROM documents WHERE source_id=? AND external_id=?",
      )
      .get(source, id);
  return { db, writeGate, clock, service, proposal, id, document, taskMirror };
}

it("refreshes both searchable projections when a grounded save rewrites the canonical task", async () => {
  const { db, service, proposal, id, document } = await fixture();
  const before = document()!;
  await service.save(proposal);
  const text = "Check the printed index before binding.";
  expect(getOpenLoop(db, id)).toMatchObject({ title: proposal.title, description: text });
  expect(document(KNOWLEDGE_SOURCE_ID)?.content).toContain(text);
  expect(document()).toEqual({
    id: before.id,
    title: proposal.title,
    content: `# ${proposal.title}\n\nState: open\n\n${text}\n\n## History\n- 1970-01-01T00:00:00.010Z — First proof received.`,
  });
  expect(prepareKnowledgeEvidenceRevision(db)(before.id)).toBeNull();
});

it.each(["body", "metadata"])(
  "repairs stale %s on an unchanged proof without updating the task",
  async (part) => {
    const { db, service, proposal, id, document } = await fixture();
    await service.save(proposal);
    const current = document();
    const task = getOpenLoop(db, id);
    if (part === "body")
      db.prepare("UPDATE documents SET content='old',content_hash='older' WHERE id=?").run(
        current!.id,
      );
    else db.prepare("UPDATE documents SET metadata='{}' WHERE id=?").run(current!.id);
    service.deps.clock = () => 99;
    await service.save({ ...proposal, expectedRevision: 1 });
    expect(getOpenLoop(db, id)).toEqual(task);
    expect(document()).toEqual(current);
    expect(
      db
        .prepare(
          "SELECT json_extract(metadata,'$.extra.confidence') confidence FROM documents WHERE id=?",
        )
        .get(current!.id),
    ).toEqual({ confidence: task!.confidence });
  },
);

it.each(["edit", "ledger", "retire", "delete"])(
  "rejects a concurrent %s at the same clock tick",
  async (change) => {
    const { db, writeGate, clock, service, proposal, id, document, taskMirror } = await fixture();
    const save = writeGate["knowledge.saveOwned"];
    writeGate["knowledge.saveOwned"] = async (...args) => {
      if (change === "ledger")
        appendOpenLoopLedger(db, id, { runId: "other", note: "A new proof arrived." }, clock());
      if (change === "edit") updateOpenLoop(db, id, { title: "Check the final index" }, clock());
      if (change === "retire" || change === "delete") {
        deleteOpenLoop(db, id, { retire: change === "retire", now: clock() });
        await taskMirror.remove([id]);
      } else await taskMirror.refresh(id);
      return save(...args);
    };
    await expect(service.save(proposal)).rejects.toMatchObject({
      code: change === "delete" ? "reference_invalid" : "revision_conflict",
    });
    expect(getKnowledgeNode(db, id)).toBeNull();
    if (change === "ledger") {
      expect(document()?.content).toContain("A new proof arrived.");
      expect(getOpenLoop(db, id)?.description).toBe("Read the index.");
      writeGate["knowledge.saveOwned"] = save;
      await service.save(proposal);
      expect(document()?.content).toContain("A new proof arrived.");
      expect(document()?.title).toBe(proposal.title);
    } else if (change === "edit") expect(document()?.title).toBe("Check the final index");
    else {
      expect(document()).toBeUndefined();
      expect(getOpenLoop(db, id)).toBeNull();
    }
  },
);

it("keeps a retained outcome searchable as knowledge only", async () => {
  const { db, clock, service, proposal, id, document, taskMirror } = await fixture();
  await service.save(proposal);
  deleteOpenLoop(db, id, { retire: true, now: clock() });
  await taskMirror.remove([id]);
  await service.save({ ...proposal, expectedRevision: 1 });
  expect(getKnowledgeNode(db, id)?.canonicalFields.state).toBe("retired");
  expect(document()).toBeUndefined();
  expect(document(KNOWLEDGE_SOURCE_ID)?.content).toContain(
    "Check the printed index before binding.",
  );
});

it("honors task document privacy suppression during a save", async () => {
  const { db, service, proposal, id, document, taskMirror } = await fixture();
  await taskMirror.remove([id]);
  tombstoneDocuments(db, OPEN_LOOP_PROVIDER_ID, OPEN_LOOP_SOURCE_ID, [id]);
  await service.save(proposal);
  expect(document()).toBeUndefined();
});

it("rolls back the owner revision if projecting its task fails", async () => {
  const { db, service, proposal, id, document } = await fixture();
  const prior = document();
  db.exec(`CREATE TRIGGER reject_task_projection BEFORE UPDATE ON documents
           WHEN NEW.source_id='${OPEN_LOOP_SOURCE_ID}' BEGIN SELECT RAISE(ABORT, 'projection rejected'); END`);
  await expect(service.save(proposal)).rejects.toThrow("projection rejected");
  expect(getKnowledgeNode(db, id)).toBeNull();
  expect(getOpenLoop(db, id)?.title).toBe(prior?.title);
  expect(document()).toEqual(prior);
});

it("blocks a task projection after a Lab opt-out", async () => {
  const { db, service, proposal, id, document } = await fixture();
  const prior = document();
  service.deps.tasksEnabled = () => false;
  await expect(service.save(proposal)).rejects.toMatchObject({ code: "reference_invalid" });
  expect(getKnowledgeNode(db, id)).toBeNull();
  expect(document()).toEqual(prior);
});

it("keeps the existing task when its evidence is excluded during verification", async () => {
  const { db, service, proposal, id, document } = await fixture();
  const prior = document();
  const excluded: string[] = [];
  service.deps.getEntailmentVerifier = async () => ({
    dispose() {},
    async verify() {
      excluded.push("notes");
      return { label: "entailment", probability: 1 };
    },
  });
  const sourceFence = createBrainSourceFence(db, () => excluded);
  await expect(service.save({ ...proposal, sourceFence })).rejects.toMatchObject({
    code: "revision_conflict",
  });
  expect(getKnowledgeNode(db, id)).toBeNull();
  expect(document()).toEqual(prior);
});

it("keeps title-only tasks unchanged on proof maintenance without reindexing", async () => {
  const { db, clock, service, proposal, id, document, taskMirror } = await fixture();
  updateOpenLoop(db, id, { description: "" }, clock());
  await taskMirror.refresh(id);
  const prior = document()!;
  service.deps.clock = () => 100;
  db.exec(`CREATE TRIGGER reject_extra_task_write BEFORE INSERT ON documents
           WHEN NEW.source_id='${OPEN_LOOP_SOURCE_ID}' BEGIN SELECT RAISE(ABORT, 'redundant task write'); END`);
  await service.save({
    ...proposal,
    title: prior.title,
    markdown: proposal.markdown.replace("Check the printed index before binding.", prior.title),
  });
  expect(getOpenLoop(db, id)).toMatchObject({ description: "", lastUpdate: clock() });
  expect(document()).toEqual(prior);
});

it("refuses a queued task projection while the owner row awaits privacy erasure", async () => {
  const { db, clock, writeGate, id, document, taskMirror } = await fixture();
  const project = writeGate["knowledge.projectLoop"];
  writeGate["knowledge.projectLoop"] = async (projection) => {
    db.prepare("INSERT INTO knowledge_node_tombstones(id,deleted_at) VALUES(?,?)").run(id, clock());
    await taskMirror.remove([id]);
    expect(db.prepare("SELECT id FROM open_loops WHERE id=?").get(id)).toEqual({ id });
    const accepted = await project(projection);
    expect(accepted).toBe(false);
    expect(document()).toBeUndefined();
    return accepted;
  };
  await taskMirror.refresh(id);
  expect(document()).toBeUndefined();
});

it("cannot overwrite a newer owner save with a queued ordinary refresh", async () => {
  const { writeGate, service, proposal, id, document, taskMirror } = await fixture();
  const project = writeGate["knowledge.projectLoop"];
  const applied: boolean[] = [];
  writeGate["knowledge.projectLoop"] = async (projection) => {
    if (!applied.length) await service.save(proposal);
    const accepted = await project(projection);
    applied.push(accepted);
    expect(document()?.title).toBe(proposal.title);
    return accepted;
  };
  await taskMirror.refresh(id);
  expect(applied).toEqual([false, true]);
});

it.each([true, false])(
  "cannot republish a queued task after its removal (retire=%s)",
  async (retire) => {
    const { db, clock, writeGate, id, document, taskMirror } = await fixture();
    const project = writeGate["knowledge.projectLoop"];
    writeGate["knowledge.projectLoop"] = async (projection) => {
      deleteOpenLoop(db, id, { retire, now: clock() });
      await taskMirror.remove([id]);
      const accepted = await project(projection);
      expect(document()).toBeUndefined();
      return accepted;
    };
    await taskMirror.refresh(id);
    expect(document()).toBeUndefined();
  },
);
