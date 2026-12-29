// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { recallDocuments } from "../../agent/knowledge-recall.js";
import { prepareTurnContext } from "../../agent/turn-context.js";
import { ioGateFromScheduler, IoOps } from "../../scheduler/io-ops.js";
import { PreemptBuffer, PreemptToken } from "../../scheduler/preempt.js";
import { directReadPort } from "../../scheduler/read-port.js";
import { IoTaskRunner } from "../../scheduler/runners/io.js";
import { Scheduler } from "../../scheduler/scheduler.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { KNOWLEDGE_CONTEXT_READS, readPageNote, readRelatedOriginals } from "./context-reads.js";
import { prepareKnowledgeCues, publishKnowledgeCues } from "./cue-index.js";
import { buildKnowledgeDocumentInput } from "./mirror.js";
import { KNOWLEDGE_PROVIDER_ID } from "./source-meta.js";
import { saveKnowledgeNode } from "./storage.js";
import type { LinkedOriginal } from "./related-originals.js";
import type { SearchPort } from "@omnesis/agent";

const path = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
const question = "Kiln construction";
const focus = { question: "Saffron probe TR-1897", at: 200 };
let db: Database.Database;
beforeAll(() => {
  db = createFreshTestDatabase(path);
  const insert =
    db.prepare(`INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,metadata,source_created_at,source_updated_at,ingested_at,updated_at)
    VALUES(?,?,?,?,?,'Saffron probe TR-1897','v1',?,'2026-03-01','2026-03-01','2026-03-01','2026-03-01')`);
  for (const id of ["request", "reply", "evidence"])
    insert.run(id, "fixture", "test", id, id, "{}");
  db.exec(`INSERT INTO document_links(source_doc_id,link_type,raw_target,normalized_target,target_doc_id,resolved_at,created_at)
    VALUES('request','replies-to','reply','reply','reply','2026-03-01','2026-03-01')`);
  const node = saveKnowledgeNode(
    db,
    {
      id: "kiln",
      kind: "wiki",
      title: question,
      markdown: '<claim id="probe" refs="source:evidence">Saffron probe TR-1897</claim>',
      expectedRevision: 0,
      inputVersions: { "source:evidence": "v1" },
    },
    100,
  ).node;
  const mirror = buildKnowledgeDocumentInput(node);
  insert.run(
    "projection",
    KNOWLEDGE_PROVIDER_ID,
    mirror.sourceId,
    node.id,
    question,
    JSON.stringify(mirror.metadata),
  );
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
});
afterEach(() => {
  vi.useRealTimers();
});
afterAll(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(path + suffix, { force: true });
});

it("skips canceled jobs on the real user-priority worker without affecting a later turn", async () => {
  const scheduler = new Scheduler({ enablePreemption: false });
  scheduler.registerRunner(
    new IoTaskRunner({
      gatewayDbPath: path,
      heartbeatIntervalMs: 1000,
      heartbeatWarnGapMs: 10000,
      workerUrl: new URL("../../workers/io-worker.ts", import.meta.url),
      workerExecArgv: ["--import", new URL("../../workers/register-tsx.mjs", import.meta.url).href],
    }),
  );
  try {
    await scheduler.start();
    const worker = ioGateFromScheduler(scheduler);
    for (const op of [
      "io.knowledgePageNote",
      "io.knowledgeRelatedOriginals",
      "io.knowledgeOwnerOrientation",
    ])
      expect(IoOps.get(op)).toMatchObject({ runner: "io", priority: "user" });
    const canceled = new PreemptBuffer();
    canceled.requestYield();
    expect(await worker.knowledgePageNote(question, true, canceled.share())).toBe("");
    expect(await worker.knowledgeRelatedOriginals(["request"], focus, canceled.share())).toEqual(
      [],
    );
    const fresh = new AbortController().signal;
    expect(await readPageNote(worker, question, false, fresh)).toContain("wiki:kiln");
    expect(await readPageNote(worker, focus.question, false, fresh)).toBe("");
    expect(await readPageNote(worker, focus.question, true, fresh)).toContain("wiki:kiln");
    const links = await readRelatedOriginals(worker, ["request"], focus, fresh);
    expect(links.map(({ edge, ref }) => [edge, ref.documentId])).toEqual([
      ["replies-to", "reply"],
      ["claim", "evidence"],
    ]);
  } finally {
    await scheduler.dispose();
  }
});

it("stops between indexed reads and unwinds a partial batch without leaking results", async () => {
  // Trigger a cancellation from inside SQLite, after the entry check.
  const statements: string[] = [];
  let cancel = new PreemptBuffer();
  let interrupt = "knowledge_wiki_recency";
  const reader = new Database(path, {
    readonly: true,
    verbose: (sql) => {
      const statement = String(sql);
      statements.push(statement);
      if (statement.includes(interrupt)) cancel.requestYield();
    },
  });
  try {
    const reads = directReadPort(KNOWLEDGE_CONTEXT_READS, reader);
    cancel.requestYield();
    expect(await reads.knowledgePageNote(question, true, cancel.share())).toBe("");
    for (const retainedOnly of [true, false]) {
      expect(
        await reads.knowledgeOwnerOrientation(
          {
            now: 1,
            timeZone: "UTC",
            tasks: true,
            rootMaxChars: 8000,
            query: question,
            excludedSources: [],
            retainedOnly,
          },
          cancel.share(),
        ),
      ).toBe("");
    }
    expect(await reads.knowledgeRelatedOriginals(["request"], focus, cancel.share())).toEqual([]);
    expect(statements).toEqual([]);
    cancel = new PreemptBuffer();
    expect(await reads.knowledgePageNote(question, true, cancel.share())).toBe("");
    expect(cancel.isRequested()).toBe(true);
    expect(
      statements.some(
        (sql) => sql.includes("FROM knowledge_cues") || sql.includes("WITH RECURSIVE"),
      ),
    ).toBe(false);
    expect(reader.inTransaction).toBe(false);
    const query = statements.find((sql) => sql.includes(interrupt))!;
    const plan = reader
      .prepare<[], { detail: string }>("EXPLAIN QUERY PLAN " + query)
      .all()
      .map((row) => row.detail)
      .join(" ");
    expect(plan).toContain("knowledge_wiki_recency");
    expect(plan).toContain("idx_documents_source_external_id (source_id=? AND external_id=?)");
    expect(plan).not.toContain("TEMP B-TREE");
    statements.length = 0;
    interrupt = "FROM document_links";
    cancel = new PreemptBuffer();
    expect(await reads.knowledgeRelatedOriginals(["request"], focus, cancel.share())).toEqual([]);
    expect(cancel.isRequested()).toBe(true);
    expect(statements.filter((sql) => sql.includes("FROM document_links"))).toHaveLength(2);
    expect(
      statements.some(
        (sql) => sql.includes("FROM knowledge_cues") || sql.includes("FROM knowledge_dependencies"),
      ),
    ).toBe(false);
    expect(reader.inTransaction).toBe(false);
    statements.length = 0;
    interrupt = "FROM knowledge_claims c LEFT JOIN knowledge_dependencies";
    cancel = new PreemptBuffer();
    expect(await reads.knowledgeRelatedOriginals(["request"], focus, cancel.share())).toEqual([]);
    expect(cancel.isRequested()).toBe(true);
    expect(statements.some((sql) => sql.includes("SELECT c.support_logic"))).toBe(false);
    expect(reader.inTransaction).toBe(false);
  } finally {
    reader.close();
  }
});

it("signals the queued page job at the shared deadline and discards late titles", async () => {
  vi.useFakeTimers();
  const blocked = Promise.withResolvers<string>();
  const started = Promise.withResolvers<PreemptToken>();
  const reads = {
    ...directReadPort(KNOWLEDGE_CONTEXT_READS, db),
    knowledgePageNote(_message: string, _suggest: boolean, flag: SharedArrayBuffer) {
      started.resolve(new PreemptToken(flag));
      return blocked.promise;
    },
  };
  const prepare = prepareTurnContext(
    {
      namedPagesNote: (q, suggest, signal) => readPageNote(reads, q, suggest, signal),
      profileSection: () => Promise.resolve("profile"),
    },
    { kind: "operator" },
    question,
  )!;
  const pending = prepare(new AbortController().signal);
  const flag = await started.promise;
  await vi.advanceTimersByTimeAsync(199);
  expect(flag.requested()).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(flag.requested()).toBe(true);
  const result = await pending;
  blocked.resolve("late title");
  const onTime = { systemPromptSection: "profile", modelNote: "" };
  expect(result).toMatchObject(onTime);
  expect(result.guardStart!()()).toBe(true);
  // Rechecking the surviving profile must never revive a timed-out title.
  await result.refresh!();
  expect(result).toMatchObject(onTime);
  await result.confirmInherited!();
  expect(result).toMatchObject(onTime);
});

it.each(["abort", "deadline"])("signals an abandoned survey graph on %s", async (reason) => {
  vi.useFakeTimers();
  const blocked = Promise.withResolvers<LinkedOriginal[]>();
  const started = Promise.withResolvers<PreemptToken>();
  const controller = new AbortController();
  const reads = {
    ...directReadPort(KNOWLEDGE_CONTEXT_READS, db),
    knowledgeRelatedOriginals(_ids: string[], _focus: unknown, flag: SharedArrayBuffer) {
      started.resolve(new PreemptToken(flag));
      return blocked.promise;
    },
  };
  const port: SearchPort = {
    originalPreviews: (hits) => hits,
    search: ({ query }) =>
      Promise.resolve({
        query,
        durationMs: 1,
        results: [{ documentId: "request", sourceId: "test", sourceType: "test", title: question }],
      }),
  };
  const pending = recallDocuments(
    port,
    { question, survey: true },
    {
      sessionId: "turn",
      messageId: "message",
      timeZone: "UTC",
      caller: { kind: "operator" },
      abortSignal: controller.signal,
    },
    undefined,
    (ids, query, signal) => readRelatedOriginals(reads, ids, query, signal),
  );
  const flag = await started.promise;
  await vi.advanceTimersByTimeAsync(149);
  expect(flag.requested()).toBe(false);
  if (reason === "abort") {
    controller.abort();
    await expect(pending).rejects.toThrow();
  } else {
    await vi.advanceTimersByTimeAsync(1);
    expect((await pending).previews?.map((ref) => ref.documentId)).toEqual(["request"]);
  }
  expect(flag.requested()).toBe(true);
  blocked.resolve([]);
});
