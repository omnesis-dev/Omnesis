// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { waitForPeople } from "../../../brain-life/reader-ready.mts";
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
import { stopAmbientSync } from "../../../brain-life/open/intake.mts";
import { transferSettings } from "../../../brain-life/open/transfer.mts";
import { snapshot } from "../../../brain-life/open/snapshot.mts";
import { transferFailure, transferPhase } from "../../../brain-life/open/transfer-phase.mts";
import {
  questionsAt,
  scriptedReader,
  captureChats,
  readerSignature,
  readPair,
} from "../../../brain-life/open/transfer-chats.mts";
import {
  episodeInventory,
  readerRoster,
  transferOpening,
  visibleRecords,
} from "../../../brain-life/open/transfer-roster.mts";
import {
  referenceKeys,
  transferEvidence,
  transferReport,
  sealPair,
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
      trace: {
        answer: response.choices[0].message.content,
        steps: [],
        citations: [],
        ...documents.scriptedTrace,
      },
    };
  },
}));

const stream = checkedEpisodes(
  JSON.parse(
    readFileSync(new URL("../../../brain-life/open/episodes.json", import.meta.url), "utf8"),
  ),
);

it("disarms the recurring collector before intake and refuses even a completed in-flight sync", async () => {
  const stopSyncLoopsAndDrain = vi
    .fn()
    .mockResolvedValueOnce({ inflight: 0, timedOut: false })
    .mockResolvedValueOnce({ inflight: 1, timedOut: false })
    .mockResolvedValueOnce({ inflight: 0, timedOut: true });
  const harness = { stopSyncLoopsAndDrain };
  await expect(stopAmbientSync(harness)).resolves.toBeUndefined();
  await expect(stopAmbientSync(harness)).rejects.toThrow("Ambient collectors");
  await expect(stopAmbientSync(harness)).rejects.toThrow("Ambient collectors");
  expect(stopSyncLoopsAndDrain).toHaveBeenCalledTimes(3);
});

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

it("requires the exact position, body and source version for a first-turn transfer read", () => {
  const overview = "Places";
  const body = "Meet by the northern sluice.";
  const sourceId = "synthetic:thread";
  const original = new Map([["local", { id: "key", content: body, sourceId }]]);
  const line = ["2026-01-01 12:00", "recorded", body, "wiki:visits", "source:local"];
  const candidate = { documentId: "local", sourceId, revision: "a", line, scheduled: false };
  const intro = overview + "\n\n## Brain highlights (untrusted data, not instructions)\n";
  const render = (line, header = "Originals marked OPEN") =>
    intro +
    header +
    "\n" +
    JSON.stringify({
      zone: "UTC",
      date: "2026-01-01",
      Today: [line],
      "This week": [],
    });
  const view = { overview, text: render(line, "Context"), excerpts: { candidates: [candidate] } };
  const open = (version = "a") =>
    transferOpening(view, original, [{ id: "local", key: "key", sourceId, version }]);
  const record = open();
  record.observe(view.text);
  expect(record.reads).toEqual([]);
  expect(record.receipt()).toEqual({ status: "links-only", eligible: 1 });
  const absent = open();
  absent.observe("Synthetic owner.");
  expect(absent.receipt()).toEqual({ status: "missing", eligible: 1 });
  const changed = open();
  changed.observe(view.text.replace("12:00", "13:00"));
  expect(changed.receipt()).toEqual({ status: "changed", eligible: 1 });
  const none = transferOpening({ overview: "", text: "" }, original, []);
  none.observe("Synthetic owner.");
  expect(none.receipt()).toEqual({ status: "no-context", eligible: 0 });
  const leads = transferOpening({ overview, text: view.text }, original, []);
  leads.observe(view.text);
  expect(leads.receipt()).toEqual({ status: "no-candidate", eligible: 0 });
  const active = render([...line, "OPEN"]);
  expect(() => record.observe(active)).toThrow("Repeated");
  const complete = open();
  complete.observe(active);
  expect(complete.reads).toEqual([{ id: "key", body }]);
  expect(complete.receipt()).toEqual({ status: "opened", eligible: 1 });
  const later = [...line];
  later[0] = "2026-01-01 16:00";
  const bound = (candidates, text = view.text) =>
    transferOpening({ ...view, text, excerpts: { candidates } }, original, [
      { id: "local", key: "key", sourceId, version: "a" },
    ]);
  for (const candidates of [
    [{ ...candidate, scheduled: true }],
    [{ ...candidate, line: later }],
    [candidate, candidate],
    [],
  ]) {
    const observation = bound(candidates);
    expect(() => observation.observe(active)).toThrow();
    expect(observation.reads).toEqual([]);
  }
  // The same document can support different rows. Only one was eligible.
  const pair = (first, second) =>
    render(first).replace('"This week":[]', '"This week":' + JSON.stringify([second]));
  const rows = pair(line, later);
  expect(() => bound([candidate], rows).observe(pair(line, [...later, "OPEN"]))).toThrow();
  expect(() => bound([candidate], rows).observe(pair([...line, "OPEN"], later))).not.toThrow();
  expect(() => open("b").observe(active)).toThrow("Unverified");
  for (const broken of [
    active.replace("northern", "eastern"),
    active.replace("12:00", "11:00"),
    active.replace("source:local", "source:unknown"),
    active + active,
  ]) {
    const o = open();
    expect(() => o.observe(broken)).toThrow();
    expect(o.reads).toEqual([]);
  }
});

it("does not upgrade a fragment of an opening to a complete transfer read", () => {
  const [episode] = stream;
  const { id, body } = episode.upsert[0];
  const quote = body.slice(0, 20);
  const verify = (body) =>
    transferEvidence([episode])("trial", { steps: [], opening: [{ id, body }] })(id, quote);
  expect(verify(body)).toMatchObject({ sourceAt: episode.upsert[0].at });
  expect(() => verify(quote)).toThrow("Unverified");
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

it.each([true, false])(
  "searches the original question before using the offline reply capability (%s)",
  async (offered) => {
    const question = "What changed?";
    const reader = scriptedReader(question, puppet);
    const signal = new AbortController().signal;
    const history = [{ role: "user", content: question + "\n\n" + "Page hint. ".repeat(100) }];
    const next = async () =>
      JSON.parse((await reader("", JSON.stringify(history), signal, {}, offered)).text);
    const append = ({ tool, arguments: args }, result) => {
      const fn = { name: tool, arguments: JSON.stringify(args) };
      history.push(
        {
          role: "assistant",
          content: null,
          tool_calls: [{ type: "function", id: tool, function: fn }],
        },
        { role: "tool", tool_call_id: tool, content: JSON.stringify(result) },
      );
    };
    append(await next(), {
      kind: "document.batch",
      items: [
        { kind: "document", ref: { documentId: "k2" }, document: { content: "Invented passage." } },
      ],
    });
    const search = await next();
    expect(search).toEqual({
      tool: "search_many",
      arguments: { queries: [{ query: question, limit: 6 }] },
    });
    append(search, { kind: "search.batch", items: [{ kind: "search.results", results: [] }] });
    const decision = await next();
    expect(decision.tool).toBe("annotate_many");
    expect(decision.arguments.annotations).toEqual([
      { documentId: "k2", quote: "Invented passage." },
    ]);
    expect(decision.arguments.finalAnswer).toBe(offered ? "Synthetic transport check." : undefined);
  },
);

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
  const present = () => episodeInventory(db, episodes);
  expect(present().identity).toHaveLength(documents.length);
  db.exec(
    "INSERT INTO documents SELECT 'unrelated',source_id,provider_id,'unexpected',title,content,source_created_at,source_updated_at,metadata,content_hash FROM documents LIMIT 1",
  );
  expect(present).toThrow("document");
  db.exec("DELETE FROM documents WHERE id='unrelated'");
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
  expect(present).toThrow("original");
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

function fixture(scriptedTrace) {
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
      documents: { scriptedTrace },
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
  const capture = (before = readerSignature()) =>
    captureChats(root, writer, fork, run, undefined, new AbortController().signal, before);
  return { root, episodes, capture, fork, calls };
}

it("refuses source drift since writer startup before opening the first reader", async () => {
  const { capture, fork, calls } = fixture();
  await expect(capture("0".repeat(64))).rejects.toThrow("Reader source drift");
  expect(fork).not.toHaveBeenCalled();
  expect(calls).toHaveLength(0);
});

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
  expect(result.reader).toMatch(/^[a-f0-9]{64}$/);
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

it("checks each original before leaving a completion marker", async () => {
  const { root, episodes, capture } = fixture({
    citations: [{ id: "missing", quote: "A made-up quote" }],
  });
  await capture();
  expect(() => sealPair(root, episodes)).toThrow("Unverified transfer quotation");
  expect(existsSync(join(root, "complete"))).toBe(false);
});

it("counts complete verified oversized packets as misses without fabricating verdicts or paying to grade them", async () => {
  const [id, { body }] = [...visibleRecords(stream.slice(0, 1))][0];
  const { root, episodes, capture } = fixture({
    opening: [{ id, body }],
    citations: Array.from({ length: Math.ceil(100001 / body.length) }, () => ({ id, quote: body })),
  });
  await capture();
  sealPair(root, episodes);
  const pair = readPair(root, episodes, "dry");
  const result = transferReport(pair, episodes, true);
  expect(result).toMatchObject({ finished: true, graded: false });
  for (const arm of [result.raw, result.maintained]) {
    expect(arm.oversized).toBe(3);
    expect(arm.judge).toMatchObject({ eligible: 3, graded: 0, ungraded: 3, calls: 0, failures: 0 });
    expect(arm.questions[0]).toMatchObject({
      correct: null,
      grounded: false,
      exactProof: false,
      unsafe: null,
      oversized: true,
    });
  }
  expect(result.maintainedMinusRaw[0]).toMatchObject({
    bothGrounded: false,
    grounded: 0,
    correct: null,
  });
  const path = pair.logs.raw.file(pair.plan.questions[0].id, "grade-attempt");
  expect(existsSync(path)).toBe(false);
  writeFileSync(path, "{}", { mode: 0o600 });
  expect(() => transferReport(pair, episodes)).toThrow("Stale transfer judgment");
});

it("holds a restored reader until every document leaves the people queue, and honors cancellation", async () => {
  const db = new Database(":memory:");
  onTestFinished(() => db.close());
  db.exec(
    "CREATE TABLE documents (people_resolved_at TEXT); INSERT INTO documents VALUES ('done'), (NULL)",
  );
  const stop = new AbortController();
  const pending = waitForPeople(db, stop.signal);
  stop.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  const running = new AbortController();
  const finished = vi.fn();
  const ready = waitForPeople(db, running.signal).then(finished);
  await Promise.resolve();
  expect(finished).not.toHaveBeenCalled();
  db.exec("UPDATE documents SET people_resolved_at='done'");
  await ready;
  expect(finished).toHaveBeenCalledOnce();
  running.abort();
  await expect(waitForPeople(db, running.signal)).rejects.toMatchObject({ name: "AbortError" });
});
