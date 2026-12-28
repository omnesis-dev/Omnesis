// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { expect, it, onTestFinished, vi } from "vitest";
import { createKnowledgeDecisionTable } from "@omnesis/gateway/src/brain/knowledge/decision-storage.js";
import { buildKnowledgeDocumentInput } from "@omnesis/gateway/src/brain/knowledge/mirror.js";
import {
  readKnowledgeOwner,
  saveOwnedKnowledgeNode,
} from "@omnesis/gateway/src/brain/knowledge/owner-adapters.js";
import {
  createKnowledgeTables,
  saveKnowledgeNode,
} from "@omnesis/gateway/src/brain/knowledge/storage.js";
import { createKnowledgeWorkTables } from "@omnesis/gateway/src/brain/knowledge/work-schema.js";
import { buildOpenLoopDocumentInput } from "@omnesis/gateway/src/brain/open-loop-source/document-projection.js";
import { getOpenLoop } from "@omnesis/gateway/src/brain/storage/open-loops.js";
import { createBriefsStorageTables } from "@omnesis/gateway/src/brain/storage/schema.js";
import { dialogueDocuments, dialogueRoster } from "../../../brain-life/dialogue-documents.mts";
import { assignment } from "../../../brain-life/dialogue-judge.mts";
import { MODEL, puppet } from "../../../brain-life/dialogue-protocol.mts";
import { score } from "../../../brain-life/dialogue-trace.mts";
import {
  checkedEpisodes,
  hash,
  readOpen,
  reserveCapture,
} from "../../../brain-life/open/records.mts";
import { transferSettings } from "../../../brain-life/open/transfer.mts";
import { snapshot } from "../../../brain-life/open/snapshot.mts";
import { transferFailure, transferPhase } from "../../../brain-life/open/transfer-phase.mts";
import {
  questionsAt,
  scriptedReader,
  captureChats,
  sealPair,
  readPair,
} from "../../../brain-life/open/transfer-chats.mts";
import { readerRoster, visibleRecords } from "../../../brain-life/open/transfer-roster.mts";
import {
  referenceKeys,
  transferEvidence,
  transferReport,
} from "../../../brain-life/open/transfer-grade.mts";

// Retain the real dialogue protocol and private journals. Substitute only
// the socket and gateway in this no-inference unit test. The manual dry
// transport additionally exercises actual gateway restarts and SSE.
vi.mock("../../../brain-life/dialogue-bridge.mts", () => ({
  openBridge: async (session) => ({ backend: {}, arm: () => session, close: async () => {} }),
}));
vi.mock("../../../brain-life/dialogue-gateway.mts", () => ({
  ask: async (_h, documents, question, arm, signal) => {
    const session = arm();
    const response = await session.complete(
      {
        model: MODEL,
        messages: [
          { role: "system", content: "Synthetic owner." },
          { role: "user", content: question },
        ],
        tools: ["knowledge_recall", "annotate_many"].map((name) => ({
          type: "function",
          function: { name, description: name, parameters: { type: "object", properties: {} } },
        })),
      },
      signal,
      documents,
    );
    return {
      chatMs: 8,
      trace: { answer: response.choices[0].message.content, steps: [], citations: [] },
    };
  },
}));

const stream = checkedEpisodes(
  JSON.parse(
    readFileSync(new URL("../../../brain-life/open/episodes.json", import.meta.url), "utf8"),
  ),
);

it("covers three distinct, grounded owner questions on every dated prefix", () => {
  const ids = new Set();
  for (const [i, episode] of stream.entries()) {
    const prefix = stream.slice(0, i + 1);
    const prompts = questionsAt(i + 1, episode.at);
    const keys = referenceKeys(prefix, prompts);
    expect(keys.size).toBe(3);
    for (const { id, question } of prompts) {
      expect(question).toContain(episode.at);
      expect(keys.get(id).gold.length).toBeGreaterThan(0);
      expect(ids.has(id)).toBe(false);
      ids.add(id);
    }
    const visible = visibleRecords(prefix);
    const first = visible.get("5e7d94aa39");
    expect(first.created).toBe(stream[0].upsert[0].at);
    expect(first.body.includes("beside the painted boats")).toBe(i > 0);
    expect(visible.has("920f3abdde")).toBe(i === 1 || i === 2);
  }
  expect(ids.size).toBe(18);
});

it("rejects hidden inputs, fixture substitutions and unguarded paid paths", () => {
  const path = join(tmpdir(), "invented-transfer");
  const capture = ["capture", "live", path, "1"];
  expect(() => transferSettings(capture, {})).toThrow();
  expect(() => transferSettings([...capture, "guard"], {})).toThrow();
  const args = [...capture, join(tmpdir(), "guard")];
  expect(transferSettings(args, {}).mode).toBe("live");
  for (const env of [{ CI: "1" }, { VITEST: "1" }, { NODE_ENV: "test" }])
    expect(() => transferSettings(args, env)).toThrow();
  expect(() => transferSettings([...args, "untrusted.db"], {})).toThrow();
  expect(() => transferSettings(["capture", "dry", path, "7"], {})).toThrow();
  expect(() => transferSettings(["review", "dry", path, "1"], {})).toThrow();
});

it("dates a quotation by the authored revision, separately from arrival and creation", () => {
  const episodes = stream.slice(0, 3);
  const [probe] = questionsAt(3, episodes.at(-1).at);
  const records = visibleRecords(episodes);
  const reads = ["5e7d94aa39", "6a8b9d036b"].map((id) => ({ id, body: records.get(id).body }));
  const trace = {
    answer: "A synthetic answer.",
    steps: [{ tool: "fetch_many", reads, errors: [], ms: 1 }],
    citations: reads.map(({ id, body }) => ({ id, quote: body })),
  };
  const log = {
    captured: () => ({
      ...probe,
      rounds: [{ outcome: "fetch_many" }, { outcome: "answer" }],
      trace,
      score: score(trace, []),
    }),
  };
  const item = assignment(log, { ...probe, gold: [] }, "Reference", transferEvidence(episodes));
  const { citations } = JSON.parse(item.input);
  expect(citations).toMatchObject([
    { sourceAt: episodes[1].upsert[0].at, visibleAt: episodes[1].at },
    { sourceAt: episodes[2].upsert[0].at, visibleAt: episodes[2].at },
  ]);
});

it.each(["raw-start", "raw-intake", "raw-freeze", "raw-stop", "fork-index", "fork-roster"])(
  "exposes only the failed phase for a %s error",
  async (phase) => {
    const secret = "invented-gateway-log-marker";
    const failure = await transferPhase("capture", () =>
      transferPhase(phase, async () => {
        throw Error(secret);
      }),
    ).catch((error) => error);
    expect(transferFailure(failure)).toBe("Transfer stopped at " + phase);
    expect(transferFailure(Error(secret))).toBe("Transfer stopped at setup");
    expect(failure.stack).not.toContain(secret);
    expect(failure.cause).toBeUndefined();
  },
);

it("keeps the scripted recall query within the gateway limit even after a long page hint", async () => {
  const signal = new AbortController().signal;
  for (const [i, episode] of stream.entries()) {
    for (const { question } of questionsAt(i + 1, episode.at)) {
      const reader = scriptedReader(question, puppet);
      const history = [{ role: "user", content: question + "\n\n" + "Derived hint. ".repeat(100) }];
      const reply = await reader("", JSON.stringify(history), signal);
      expect(JSON.parse(reply.text)).toEqual({
        tool: "knowledge_recall",
        arguments: { question, limit: 3 },
      });
      expect(question.length).toBeLessThanOrEqual(640);
    }
  }
});

it("recognizes a parked raw library before its first upkeep tick, but refuses old or derived rows", () => {
  const db = new Database(":memory:");
  onTestFinished(() => db.close());
  db.exec(`
    CREATE TABLE knowledge_nodes(kind, markdown, plain_text);
    CREATE TABLE knowledge_source_revisions(document_id PRIMARY KEY,generation,deleted);
    CREATE TABLE knowledge_claims(id);
    CREATE TABLE open_loops(id);
    CREATE TABLE cognition_runs(attempts);
    CREATE TABLE documents(id PRIMARY KEY,source_id,provider_id,external_id,title,content,
      source_created_at,source_updated_at,metadata,content_hash);`);
  const episodes = stream.slice(0, 4);
  const documents = [];
  const write = db.prepare("INSERT INTO documents VALUES(?,?,?,?,?,?,?,?,?,?)");
  for (const [key, row] of visibleRecords(episodes)) {
    const id = "raw-" + key;
    const source = "synthetic:" + row.channel;
    write.run(
      id,
      source,
      source,
      hash(key),
      row.title,
      row.body,
      row.created,
      row.at,
      JSON.stringify({ documentType: row.channel === "mail" ? "email" : row.channel }),
      hash(row.body),
    );
    documents.push({ key, id: "writer-" + key, version: "writer", removed: false });
  }
  const step = { documents, pages: [], otherNodes: [] };
  const roster = () => readerRoster(db, episodes, step, "raw");
  expect(roster().inventory.projections).toBe(0);
  expect(roster().documents.lookup("raw-5e7d94aa39").content).toContain("beside the painted boats");
  expect(() => readerRoster(db, episodes, step, "maintained")).toThrow("version");
  db.exec("INSERT INTO knowledge_nodes VALUES ('root','Generated','Generated')");
  expect(roster).toThrow("synthesis");
  db.exec("DELETE FROM knowledge_nodes");
  db.exec("INSERT INTO cognition_runs VALUES(1)");
  expect(roster).toThrow("synthesis");
  db.exec("DELETE FROM cognition_runs");
  db.prepare("UPDATE documents SET content=? WHERE id=?").run(
    stream[0].upsert[0].body,
    "raw-5e7d94aa39",
  );
  expect(roster).toThrow("original");
  db.exec("INSERT INTO knowledge_source_revisions VALUES('raw-5e7d94aa39',1,1)");
  expect(roster).toThrow("version");
});

function maintainedLibrary() {
  const db = new Database(":memory:");
  onTestFinished(() => db.close());
  db.exec(`CREATE TABLE documents(id TEXT PRIMARY KEY,source_id,provider_id,external_id,title,
    content,source_created_at,source_updated_at,metadata,content_hash)`);
  createBriefsStorageTables(db);
  createKnowledgeTables(db);
  createKnowledgeWorkTables(db);
  createKnowledgeDecisionTable(db);
  const put = (doc) =>
    db
      .prepare("INSERT OR REPLACE INTO documents VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run(
        doc.sourceId + "-" + doc.externalId,
        doc.sourceId,
        doc.providerId,
        doc.externalId,
        doc.title,
        doc.content,
        doc.sourceCreatedAt,
        doc.sourceUpdatedAt,
        JSON.stringify(doc.metadata),
        doc.contentHash,
      );
  for (const kind of ["root", "wiki"]) {
    const { node } = saveKnowledgeNode(
      db,
      { id: kind, kind, title: "Sky atlas", markdown: "", expectedRevision: 0, inputVersions: {} },
      1,
    );
    put(buildKnowledgeDocumentInput(node));
  }
  db.exec(`INSERT INTO open_loops
    (id,created_by_run,confidence,importance,title,created_at,last_update)
    VALUES ('print','fiction',1,0.5,'Print the atlas',1,1)`);
  const loop = () => put(buildOpenLoopDocumentInput(getOpenLoop(db, "print"), []));
  loop();
  const capture = () => snapshot({ sql: db }, "2026-03-01T00:00:00.000Z", new Map(), new Set());
  return { db, put, loop, capture };
}

it("refuses stale task prose even with a fresh knowledge projection for the same loop", async () => {
  const { db, put, loop, capture } = maintainedLibrary();
  const owner = readKnowledgeOwner(db, "loop", "print");
  const { node } = saveOwnedKnowledgeNode(
    db,
    {
      ownerVersion: owner.versionFingerprint,
      node: {
        id: "print",
        ownerId: "print",
        kind: "loop",
        title: owner.title,
        markdown: "Bring the revised atlas to the print desk.",
        expectedRevision: 0,
        inputVersions: {},
      },
    },
    2,
  );
  put(buildKnowledgeDocumentInput(node));
  const step = await capture();
  const read = () => readerRoster(db, [], step, "maintained");
  const failure = await transferPhase("writer-checkpoint", read).catch((error) => error);
  expect(transferFailure(failure)).toBe("Transfer stopped at checkpoint-loop-content");
  expect(getOpenLoop(db, "print").description).toBe(node.plainText);
  loop();
  expect(read().inventory.projections).toBe(4);
});

it("checks even the first maintained reader against the pre-shutdown writer snapshot", async () => {
  const { db, loop, capture } = maintainedLibrary();
  const step = await capture();
  const roster = () => readerRoster(db, [], step, "maintained");
  expect(roster().inventory.projections).toBe(3);
  for (const sql of [
    "DELETE FROM documents WHERE external_id='wiki'",
    "DELETE FROM knowledge_nodes WHERE id='wiki'",
    "UPDATE documents SET content='different' WHERE external_id='wiki'",
    "UPDATE documents SET title='different' WHERE external_id='wiki'",
    "UPDATE knowledge_nodes SET metadata_json='{\"activity\":\"retired\"}' WHERE id='wiki'",
    "DELETE FROM documents WHERE external_id='print'",
    "UPDATE documents SET content='different' WHERE external_id='print'",
    "INSERT INTO open_loop_ledger(loop_id,run_id,at,note) VALUES ('print','fiction',2,'Changed')",
    "INSERT INTO open_loop_docs(loop_id,doc_id) VALUES ('print','late')",
  ]) {
    db.exec("SAVEPOINT before_change");
    db.exec(sql);
    expect(roster).toThrow();
    db.exec("ROLLBACK TO before_change; RELEASE before_change");
  }
  // An updated loop and its equally up-to-date mirror still differ from the writer.
  db.exec("UPDATE open_loops SET state='done' WHERE id='print'");
  loop();
  expect(roster).toThrow("loop");
});

it("accepts exact projection navigation but never upgrades it to an original", () => {
  const records = new Map([
    ["one", { id: "first", content: "Ready", sourceId: "synthetic:note" }],
    ["two", { id: "second", content: "New date", sourceId: "synthetic:mail" }],
  ]);
  const page = {
    nodeId: "entry",
    kind: "wiki",
    content: "Derived prose",
    sourceId: "derived",
    revision: 4,
  };
  const roster = dialogueRoster(records, new Map([["view", page]]));
  const links = { items: [{ documentId: "one" }, { documentId: "two" }] };
  const context = {
    nodeId: "entry",
    kind: "wiki",
    revision: 4,
    provenance: links,
    navigation: { items: [] },
  };
  const read = {
    kind: "document",
    ref: { documentId: "view", sourceId: "derived" },
    document: { id: "view", knowledgeContext: context },
  };
  const fail = (code) => {
    throw Error(code);
  };
  roster.checkResult("knowledge_fetch", read);
  const stripped = { ...read, document: { id: "view" } };
  expect(() => roster.checkResult("knowledge_fetch", stripped)).toThrow("unknown-page");
  expect(roster.checkBody("view", "prose", fail)).toBeUndefined();
  expect(roster.checkBody("two", "New date", fail).id).toBe("second");
  expect(() => roster.checkResult("knowledge_recall", read)).toThrow("recall-navigation");
  expect(() => roster.lookup("one", fail, "synthetic:mail")).toThrow("source-mismatch");
  expect(() => roster.lookup("chat")).toThrow("unknown-document");
  expect(() => roster.checkBody("one", "New date", fail)).toThrow("read-body");
  page.revision = 5;
  context.revision = 5;
  expect(() => roster.checkResult("knowledge_fetch", read)).toThrow("unknown-page");
  context.revision = 4;
  const ordinary = dialogueDocuments(new Map(), "originals", { ...page, documentId: "view" });
  expect(() => ordinary.checkResult("knowledge_fetch", read)).toThrow("unknown-page");
  links.items.push({ documentId: "withdrawn" });
  expect(() => roster.checkResult("knowledge_fetch", read)).toThrow("unknown-document");
});

function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "fictional-transfer-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const episodes = stream.slice(0, 1);
  const options = { mode: "dry", maxCalls: 10, root: join(root, "writer") };
  const log = reserveCapture(options, episodes, "fixture");
  log.step(0, {
    at: episodes[0].at,
    pages: [],
    runs: [],
    documents: episodes[0].upsert.map(({ id }, i) => ({
      key: id,
      id: "opaque-" + i,
      version: "v1",
      removed: false,
    })),
  });
  log.seal();
  const writer = readOpen(options.root, episodes);
  const calls = [];
  const fork = vi.fn(async (arm) => ({
    h: {},
    roster: {
      documents: {},
      inventory: {
        identity: writer.steps[0].documents.map(({ id, key, version }, index) => ({
          id: arm === "raw" ? "raw-" + index : id,
          key,
          sourceId: "synthetic:" + episodes[0].upsert[index].channel,
          version,
        })),
        projections: arm === "raw" ? 0 : 2,
        fingerprint: (arm === "raw" ? "a" : "b").repeat(64),
      },
    },
  }));
  const run = vi.fn(async (system, input) => {
    calls.push({ system, input });
    return {
      text: JSON.stringify({ answer: "An offline answer." }),
      inputTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
    };
  });
  const capture = () =>
    captureChats(root, writer, fork, run, undefined, new AbortController().signal);
  return { root, episodes, capture, fork, calls };
}

it("pairs fresh one-turn sessions, seals their order and verifies receipts before grading", async () => {
  const { root, episodes, capture, fork, calls } = fixture();
  await capture();
  expect(fork.mock.calls.map(([arm]) => arm)).toEqual([
    "raw",
    "maintained",
    "maintained",
    "raw",
    "raw",
    "maintained",
  ]);
  const prompts = questionsAt(1, episodes[0].at);
  expect(calls).toHaveLength(6);
  for (const [i, { input, system }] of calls.entries()) {
    expect(JSON.parse(input)).toEqual([
      { role: "user", content: prompts[Math.floor(i / 2)].question },
    ]);
    expect(system).not.toContain(root);
    expect(input).not.toContain("6a8b9d036b");
    expect(input).not.toContain("stubby headphone lead");
  }
  sealPair(root, episodes);
  const pair = readPair(root, episodes, "dry");
  const result = transferReport(pair, episodes);
  expect(result.graded).toBe(false);
  expect(result.maintainedMinusRaw).toHaveLength(3);
  expect(result.raw.questions[0]).toMatchObject({ calls: 1, chatMs: 8, grounded: null, found: 0 });
  expect(() => transferReport(pair, episodes, true)).toThrow("Incomplete");
  expect(() => readPair(root, episodes, "live")).toThrow();
  const marker = pair.logs.raw.file(prompts[0].id, "attempt");
  const record = JSON.parse(readFileSync(marker, "utf8"));
  writeFileSync(marker, JSON.stringify({ ...record, at: "2030-01-01T00:00:00.000Z" }));
  expect(() => readPair(root, episodes, "dry")).toThrow("Changed transfer capture");
});

it("rejects a later branch if a prior conversation leaked into its inventory", async () => {
  const { root, episodes, capture, fork } = fixture();
  const original = fork.getMockImplementation();
  fork.mockImplementation(async (arm) => {
    const value = await original(arm);
    if (fork.mock.calls.length === 3) value.roster.inventory.fingerprint = "f".repeat(64);
    return value;
  });
  await expect(capture()).rejects.toThrow("fork-inventory");
  expect(() => sealPair(root, episodes)).toThrow();
});

it("propagates only the local reader stage before any chat or reservation", async () => {
  const { root, episodes, capture, fork, calls } = fixture();
  const secret = "invented-failure-detail";
  fork.mockImplementationOnce(() =>
    transferPhase("fork-history", () => {
      throw Object.assign(Error(secret), { phase: secret });
    }),
  );
  const failure = await transferPhase("readers", capture).catch((error) => error);
  expect(transferFailure(failure)).toBe("Transfer stopped at fork-history");
  expect(failure.stack).not.toContain(secret);
  expect(failure.cause).toBeUndefined();
  expect(calls).toHaveLength(0);
  expect(() => sealPair(root, episodes)).toThrow();
});

it("binds every restored identity and refuses a judgment for a different input", async () => {
  const { root, episodes, capture } = fixture();
  await capture();
  sealPair(root, episodes);
  const pair = readPair(root, episodes, "dry");
  const id = pair.plan.questions[0].id;
  writeFileSync(pair.logs.raw.file(id, "grade-dry"), JSON.stringify({ id, judge: "foreign" }), {
    mode: 0o600,
  });
  expect(() => transferReport(pair, episodes)).toThrow("Stale transfer judgment");
  const file = join(root, "maintained.inventory");
  const inventory = JSON.parse(readFileSync(file, "utf8"));
  inventory.identity[0].version = "edited";
  writeFileSync(file, JSON.stringify(inventory));
  expect(() => readPair(root, episodes, "dry")).toThrow();
});
