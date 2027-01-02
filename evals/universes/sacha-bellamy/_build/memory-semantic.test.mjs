// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { lexical, retrieve } from "../../../brain-life/recall.mts";
import { database, populate } from "../../../brain-life/replay.mts";
import {
  cachedSemanticPort,
  prepareSemanticCache,
  searchRequests,
  semanticDocuments,
} from "../../../brain-life/semantic.mts";
import { streamDocuments } from "../../../brain-life/stream/index.ts";
import { replayTimeline } from "../../../brain-life/stream-replay.mts";

let root, db;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "omnesis-semantic-test-"));
  db = database();
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const vector = (x = 1, y = 0) => [x, y, ...Array(1022).fill(0)];
const fake = async (texts) => texts.map(() => vector());
const doc = (id, body, title = "Fairground") => ({ id, body, title, channel: "notes" });
const idOf = (row) => row.documentId;
const at = "2026-02-14T00:00:00.000Z";
function arrive(row) {
  const digest = createHash("sha256").update(row.body).digest("hex");
  const { lastInsertRowid } = db
    .prepare("INSERT INTO documents VALUES(?,?,?,?,?,?,?)")
    .run(row.id, row.channel, digest, row.body, row.title, at, at);
  db.prepare("INSERT INTO shelf(rowid,id,title,content) VALUES(?,?,?,?)").run(
    lastInsertRowid,
    row.id,
    row.title,
    row.body,
  );
}
function withdraw(row) {
  db.prepare("DELETE FROM shelf WHERE id=?").run(row.id);
  db.prepare("DELETE FROM documents WHERE id=?").run(row.id);
}

it("retains every story and balances a nested quick sample across all nine dated background channels", () => {
  const small = semanticDocuments(1000);
  const all = semanticDocuments();
  const ids = (rows) => rows.map((r) => r.id);
  expect(all.length).toBe(14516);
  expect(new Set(ids(all)).size).toBe(all.length);
  expect(ids(small)).toEqual(ids(all.slice(0, 1000)));
  expect(ids(small.slice(0, 232))).toEqual(ids(streamDocuments));
  const channels = Object.values(Object.groupBy(small.slice(232), (r) => r.channel)).map(
    (g) => g.length,
  );
  expect(channels).toHaveLength(9);
  expect(Math.min(...channels)).toBe(80);
  expect(Math.max(...channels)).toBe(86);
  for (const n of [231, 14517, 233.5]) expect(() => semanticDocuments(n)).toThrow(/sample/);
});

it("extracts lookups and generated search phrases without using answers, hits or reference text", () => {
  expect(
    searchRequests({
      packets: [
        {
          probe: { question: " Pourquoi ici ? ", answer: "forbidden" },
          lookups: ["Pourquoi ici ?", "pivot"],
          gold: [{ anchor: "forbidden" }],
          input: { packet: [["A", "forbidden"]] },
          hits: [["forbidden"]],
        },
      ],
    }),
  ).toEqual(["Pourquoi ici ?", "Pourquoi ici ?", "pivot"]);
  expect(searchRequests({ case1: ["other phrase"], case2: [], case3: ["another"] })).toEqual([
    "other phrase",
    "another",
  ]);
  expect(() => searchRequests({ items: [{ id: "case1", answer: "bad input" }] })).toThrow();
});

it("encodes the production Qwen query prefix, deduplicates bounded text and persists only private vectors", async () => {
  const title = "Spring rehearsal";
  const native = JSON.stringify({
    externalId: "transport-key",
    messages: [{ text: "Costume measurements." }],
  });
  const rows = [doc("a", native, title), doc("b", native, title), doc("long", "🐦".repeat(450))];
  const queries = ["Quels costumes ?", "Quels costumes ?", "🌱".repeat(900)];
  const encode = vi.fn(fake);
  const summary = await prepareSemanticCache(root, rows, queries, encode);
  const [[q], [d]] = encode.mock.calls;
  const prefix =
    "Instruct: Given a search query, retrieve relevant documents that answer it\nQuery: ";
  expect(q).toEqual([prefix + queries[0], prefix + "🌱".repeat(640)]);
  expect(d).toEqual([title + "\nCostume measurements.", "Fairground\n" + "🐦".repeat(373)]);
  expect(summary.query).toMatchObject({
    rows: 3,
    unique: 2,
    hits: 0,
    embedded: 2,
    embeddedBytes: Buffer.byteLength(q.join("")),
    embeddedChars: Array.from(q.join("")).length,
  });
  expect(summary.document).toMatchObject({
    rows: 3,
    unique: 2,
    hits: 0,
    embedded: 2,
    embeddedBytes: Buffer.byteLength(d.join("")),
    embeddedChars: Array.from(d.join("")).length,
  });
  const files = readdirSync(root);
  expect(files).toHaveLength(1);
  const path = join(root, files[0]);
  if (process.platform !== "win32") expect(statSync(path).mode & 0o077).toBe(0);
  for (const secret of [title, queries[0], "transport-key"])
    expect(readFileSync(path).includes(Buffer.from(secret))).toBe(false);
  const repeat = await prepareSemanticCache(root, rows, queries, encode);
  expect(repeat.query).toMatchObject({ unique: 2, hits: 2, embedded: 0 });
  expect(repeat.document).toMatchObject({ unique: 2, hits: 2, embedded: 0 });
  expect(encode).toHaveBeenCalledTimes(2);
  const update = await prepareSemanticCache(
    root,
    [{ ...rows[0], title: "Summer rehearsal" }, rows[1]],
    [],
    encode,
  );
  expect(update.document).toMatchObject({ unique: 2, hits: 1, embedded: 1 });
  await expect(prepareSemanticCache("relative", [], [], encode)).rejects.toThrow(/absolute/);
  if (process.platform !== "win32") {
    chmodSync(root, 0o755);
    await expect(prepareSemanticCache(root, rows, queries, encode)).rejects.toThrow(/private/);
  }
});

it("resumes validated batches only, enforcing both item and UTF-8 budgets", async () => {
  const rows = Array.from({ length: 33 }, (_, i) => doc(String(i), "Banner " + i));
  let batches = 0;
  await expect(
    prepareSemanticCache(root, rows, [], async (texts) => {
      const vectors = await fake(texts);
      if (++batches === 2) vectors[4] = vector(0, 0);
      return vectors;
    }),
  ).rejects.toThrow(/invalid embedding/);
  const resumed = await prepareSemanticCache(root, rows, [], fake);
  expect(resumed.document).toMatchObject({ unique: 33, hits: 16, embedded: 17, batches: 2 });
  for (const invalid of [[], [[1, 2]], [vector(NaN)]]) {
    await expect(
      prepareSemanticCache(root, [], ["new query"], async () => invalid),
    ).rejects.toThrow();
  }
  const utf8 = Array.from({ length: 20 }, (_, i) => doc(String(i), String(i) + "🐦".repeat(500)));
  const sent = vi.fn(fake);
  const filled = await prepareSemanticCache(root, utf8, [], sent);
  expect(filled.document.batches).toBeGreaterThan(2);
  for (const [texts] of sent.mock.calls) {
    expect(texts.length).toBeLessThanOrEqual(16);
    expect(Buffer.byteLength(texts.join(""))).toBeLessThanOrEqual(7500);
  }
});

it("ranks only live versions before taking top-k, with actual citations in the downstream reader", async () => {
  const replay = populate(db, [], false);
  const question = "Où se tient le défilé ?";
  const origin = doc("original", "Costumed procession at the boathouse.");
  const noise = doc("noise", "The catalogue is back in print.");
  const late = doc("delayed", "The procession has moved to the stone archway.");
  const docs = [origin, noise, late];
  const encode = async (texts) =>
    texts.map((t) =>
      t.includes("boathouse")
        ? vector(4, 3)
        : t.includes("catalogue")
          ? vector(100, 100)
          : vector(1, 0),
    );
  await prepareSemanticCache(root, docs, [question], encode);
  const { port, stats } = cachedSemanticPort(db, root, docs);
  const top = async () => (await port.search({ query: question, limit: 1 })).results.map(idOf);
  expect(await top()).toEqual([]);
  arrive(origin);
  arrive(noise);
  // The high-norm distractor would win a raw dot product.
  expect(await top()).toEqual([origin.id]);
  arrive(late);
  expect(await top()).toEqual([late.id]);
  const probe = {
    id: "parade",
    question,
    kind: "multilingual",
    answer: "the stone archway",
    evidence: [{ key: late.id, part: "native", anchor: "the stone archway" }],
  };
  const [packet] = await retrieve(db, replay, [probe], "direct", {}, 1, port);
  expect(packet.ranks).toEqual([1]);
  expect(packet.input.packet[0].at(-1)).toBe(late.body);
  withdraw(late);
  expect(await top()).toEqual([origin.id]);
  arrive({ ...late, title: "Revised notice" });
  expect(await top()).toEqual([origin.id]);
  withdraw(late);
  arrive({ ...late, body: "A different invitation." });
  expect(await top()).toEqual([origin.id]);
  expect(stats()).toMatchObject({
    searches: 7,
    hybrid: 6,
    uniqueQueries: 1,
    queryMisses: 0,
    fallback: { noVectors: 1, queryMissing: 0, noPositiveCosine: 0 },
    livePairs: { visible: 16, stale: 2, available: 14, compared: 14 },
  });
});

it("fuses reciprocal ranks, preserving full FTS access to omitted and uncached originals", async () => {
  const a = doc("a", "Lantern lantern lantern.");
  const b = doc("b", "The lantern parade still needs a harbour permit.");
  const c = doc("c", "Riverside procession after dark.");
  const d = doc("d", "Printed programmes at the entrance.");
  const query = "lantern";
  await prepareSemanticCache(root, [b, c], [query, "harbour"], async (texts) =>
    texts.map((t) =>
      t.includes("permit") ? vector(3, 4) : t.endsWith("harbour") ? vector(-1, 0) : vector(),
    ),
  );
  const { port, stats } = cachedSemanticPort(db, root, [b, c, d]);
  for (const row of [a, b, c, d]) arrive(row);
  const keyword = lexical(db);
  expect((await keyword.search({ query })).results.map(idOf)).toEqual(["a", "b"]);
  // Both lanes found b. The lexical winner a wins its tie with c, even
  // though a was outside the embedding sample and has no cached vector.
  const hybrid = await port.search({ query, limit: 3 });
  expect(hybrid.results.map(idOf)).toEqual(["b", "a", "c"]);
  expect(hybrid.results.at(-1).snippet).toBe(c.body);
  for (const term of ["programmes", "programmes", "harbour"]) {
    const request = { query: term, limit: 1 };
    expect((await port.search(request)).results).toEqual((await keyword.search(request)).results);
  }
  expect(stats()).toMatchObject({
    pool: { documents: 3, cached: 2, missing: 1, cachedQueries: 2 },
    searches: 4,
    hybrid: 1,
    uniqueQueries: 3,
    queryMisses: 2,
    uniqueQueryMisses: 1,
    semanticOnly: 1,
    fallback: { queryMissing: 2, noPositiveCosine: 1, noVectors: 0 },
    livePairs: { visible: 16, outsideSample: 4, cacheMiss: 4, available: 8, compared: 4 },
  });
  await expect(port.search({ query }, AbortSignal.abort())).rejects.toThrow();
  await expect(port.search({ query, filters: { sourceIds: ["any"] } })).rejects.toThrow(
    /unfiltered/,
  );
});

it("keeps score ties deterministic across insertion orders", async () => {
  const docs = [doc("z", "Opening parade."), doc("a", "Morning procession.")];
  const query = "Défilé";
  await prepareSemanticCache(root, docs, [query], fake);
  const { port } = cachedSemanticPort(db, root, docs);
  for (const order of [docs, docs.toReversed()]) {
    for (const row of order) arrive(row);
    expect((await port.search({ query, limit: 2 })).results.map(idOf)).toEqual(["a", "z"]);
    for (const row of docs) withdraw(row);
  }
});

it("replays the dated database across exact arrival and deletion boundaries using the vectors engine", async () => {
  const draft = streamDocuments.find((d) => d.id === "0e093d40dfd534");
  const question = "紙の当直表には何が書いてある？";
  await prepareSemanticCache(root, [draft], [question], fake);
  const before = new Date(Date.parse(draft.arrived) - 1).toISOString();
  const probes = [before, draft.arrived, draft.deleted].map((asOf, i) => ({
    id: "draft-" + i,
    asOf,
    question,
    kind: i === 1 ? "multilingual" : "absent",
    evidence: i === 1 ? [{ key: draft.id, part: "native", anchor: "catalogue cover" }] : [],
    answer: i === 1 ? "Sacha on catalogue cover." : "",
  }));
  const { packets, semantic } = await replayTimeline(probes, "direct", {}, 1, {}, true, {
    cacheRoot: root,
    documentLimit: 232,
  });
  expect(packets.map((p) => p.ids)).toEqual([[], [draft.id], []]);
  expect(packets[1].ranks).toEqual([1]);
  expect(semantic).toMatchObject({
    pool: { documents: 232, cached: 1, missing: 231 },
    searches: 3,
    hybrid: 1,
    uniqueQueries: 1,
    queryMisses: 0,
    fallback: { noVectors: 2 },
    livePairs: { compared: 1 },
  });
  expect(semantic.livePairs.outsideSample).toBeGreaterThan(0);
});

it("shares a committed live set, never serving a rolled-back or mixed revision", async () => {
  const stable = doc("kept", "The arena is booked.");
  const pending = doc("appeal", "Scheduling is postponed.");
  const query = "会場";
  await prepareSemanticCache(root, [stable, pending], [query], fake);
  const { port, stats } = cachedSemanticPort(db, root, [stable, pending]);
  const ask = () => port.search({ query, limit: 1 });
  arrive(stable);
  await Promise.all([ask(), ask()]);
  expect(stats().membershipScans).toBe(1);
  db.exec("BEGIN");
  try {
    arrive(pending);
    await expect(ask()).rejects.toThrow(/committed/);
  } finally {
    db.exec("ROLLBACK");
  }
  expect((await ask()).results.map(idOf)).toEqual([stable.id]);
  const interrupted = ask();
  arrive(pending);
  await expect(interrupted).rejects.toThrow(/changed/);
  expect((await ask()).results.map(idOf)).toEqual([pending.id]);
  expect(stats()).toMatchObject({ membershipScans: 3, searches: 4 });
});
