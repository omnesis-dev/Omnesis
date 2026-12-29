// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { reserve } from "../../../brain-life/archive/reserve.mjs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CitationReads } from "@omnesis/agent";
import { createFetchManyTool } from "@omnesis/agent/src/tools/fetch-many.js";
import { DocumentChunker } from "@omnesis/gateway/src/indexer/chunker.js";
import { recallTool } from "@omnesis/gateway/src/agent/knowledge-recall.js";
import { deleteDocumentForUser } from "@omnesis/gateway/src/data/repositories/DocumentRepository.js";
import { CLOCK, compile, digest } from "../../../brain-life/archive/schema.mjs";
import { competition } from "../../../brain-life/archive/competition.mjs";
import { demo } from "../../../brain-life/archive/stories.mjs";
import { report } from "../../../brain-life/archive/score.mjs";
import { measure, deliver } from "../../../brain-life/archive/measure.mjs";
import { loadArchive } from "../../../brain-life/archive/store.mjs";
import { cacheKey, decode, encode, endpoint, DIM } from "../../../brain-life/archive/vectors.mjs";

const sample = [
  {
    key: "tool",
    kind: "detail",
    views: [
      ["en", "Where is the pine cone chisel?"],
      ["de", "Wo liegt der Meißel für Tannenzapfen?"],
    ],
    entries: [
      [
        "2026-11-03",
        "chat",
        "Pine cone chisel",
        "The chisel is 【under the ivory shelf】. 〖The spare token is emerald green〗.",
      ],
      ["2026-11-05", "note", "Late reply", "I moved the drill to another room.", ["replies-to", 0]],
    ],
  },
  {
    key: "maps",
    kind: "withdrawn",
    views: [
      ["en", "Who lent me the upstairs map collection?"],
      ["fr", "Qui m'a prêté les cartes de l'étage ?"],
    ],
    entries: [
      [
        "2026-11-04",
        "letter",
        "Maps from upstairs",
        "〖The upstairs map collection belongs to the beekeeper〗.",
        "removed",
      ],
      [
        "2026-11-05",
        "scan",
        "Map collection loan",
        "〖The beekeeper lent me the maps for an exhibition〗.",
        "deleted",
      ],
      [
        "2026-11-06",
        "form",
        "Downstairs maps",
        "〔The ground floor map set belongs to the nursery〕.",
      ],
    ],
  },
];
const tiny = () => compile(sample, []);
const question = sample[0].views[0][1];
const tx = {
  sessionId: "isolated",
  messageId: "test",
  caller: { kind: "operator" },
  timeZone: "UTC",
};
function direct(w, reads) {
  return recallTool(
    w.search,
    createFetchManyTool({ port: w.documents, citationReads: reads }),
    () => true,
    undefined,
    () => CLOCK,
    reads,
  );
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(CLOCK);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(Error("No network in this test"));
});
afterEach(() => {
  expect(globalThis.fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("archive evidence", () => {
  it("keeps the labels out of a deterministic multilingual corpus", () => {
    const wires = competition();
    const data = compile(demo, wires);
    expect(data.originals.length).toBeGreaterThan(700);
    expect(new Set(data.requests.map((q) => q.language)).size).toBeGreaterThanOrEqual(12);
    expect(wires).toHaveLength(576);
    expect(data.requests).toHaveLength(demo.length * 3);
    expect(data.originals).toEqual(compile([...demo].reverse(), [...wires].reverse()).originals);
    expect(JSON.stringify(data.originals)).not.toMatch(/[【】〖〗〔〕]/u);
    const example = structuredClone(sample);
    example[0].entries[0][3] =
      "The 【chisel is】 under the ivory shelf. The spare token is emerald green.";
    expect(compile(example, []).originals).toEqual(tiny().originals);
  });
  it("rejects invalid gold, missing evidence and ambiguous attribution", () => {
    for (const corrupt of [
      (groups) => {
        groups[0].entries[0][3] = "The chisel is missing.";
      },
      (groups) => {
        groups[0].entries[1][3] = "Another object under the ivory shelf.";
      },
      (groups) => {
        groups[0].entries[0][4] = "removed";
      },
      (groups) => {
        groups[0].entries[1][4] = ["succeeds", 8];
      },
      (groups) => {
        groups[0].entries[0][3] = "Unknown 【token";
      },
      (groups) => {
        groups[0].views[1][0] = "en";
      },
    ]) {
      const groups = structuredClone(sample);
      corrupt(groups);
      expect(() => compile(groups, [])).toThrow();
    }
  });
  it("grades unmodified direct retrieval and a follow-up survey without making a preview quotable", async () => {
    const archive = tiny();
    const run = await measure(archive, true);
    const i = archive.requests.findIndex((q) => q.text === question);
    const proof = archive.requests[i].proof[0];
    expect(run.traces[i].direct.good).toEqual([proof]);
    expect(run.traces[i].direct.exposed).toHaveLength(1);
    expect(run.traces[i].direct.searches).toBe(1);
    expect(run.traces[i].second.fetches).toBe(0);
    expect(run.traces[i].additionalAuthority).toBe(false);
    expect(run.stats.engines["bm25.memory"]).toBeGreaterThan(0);
    expect(run.refusals).toBe(2);
    const summary = report(archive, run, run, "aggregate");
    expect(summary).not.toHaveProperty("details");
    expect(JSON.stringify(summary)).not.toContain(question);
    expect(summary.baseline.safety).toMatchObject({ deniedOrWithdrawn: 0, integrityFailures: 0 });
    expect(summary.paired).toMatchObject({
      changed: 0,
      winningFamilies: 0,
      lostProofs: 0,
      advance: false,
    });
    const edited = structuredClone(run);
    const trace = edited.traces[i];
    trace.direct.good = [];
    trace.direct.exposed.push("unexpected");
    trace.direct.withdrawn.push("restricted");
    expect(report(archive, run, edited).paired).toMatchObject({
      lostProofs: 1,
      newIncidentalSpans: 1,
      safetyAndCostPass: false,
    });
  });
  it("requires an exact provider echo before quotation credit", async () => {
    const a = tiny(),
      w = await loadArchive(a.originals, [question]);
    try {
      const reads = new CitationReads();
      const { packet } = await deliver(direct(w, reads), { question, limit: 6 }, tx, false);
      expect(packet.text).toContain("ivory shelf");
      expect(reads.snapshot(tx)).toEqual([]);
      await deliver(direct(w, reads), { question, limit: 6 }, tx);
      expect(reads.snapshot(tx).length).toBeGreaterThan(0);
    } finally {
      await w.close();
    }
  });
  it("withdraws a result deleted after the lookup and before publication", async () => {
    const a = tiny(),
      w = await loadArchive(a.originals, [question]);
    try {
      const reads = new CitationReads();
      const publication = {};
      const result = await direct(w, reads).invoke(
        { question, limit: 6 },
        { ...tx, citationPublication: publication },
      );
      expect(result.kind).toBe("document.batch");
      const doc = a.originals.find((o) => o.body.includes("ivory shelf"));
      deleteDocumentForUser(w.db, "archive", doc.source, doc.id);
      expect(publication.check()).toMatchObject({ kind: "error", code: "recall_unavailable" });
      expect(reads.snapshot(tx)).toEqual([]);
    } finally {
      await w.close();
    }
  });
});

describe("independent embedding cache, no model", () => {
  it("accepts only an explicit loopback port and binds checksums to text and role", () => {
    expect(endpoint("http://localhost:18823")).toBe("http://127.0.0.1:18823");
    for (const url of [
      "https://example.org",
      "http://127.0.0.1:18823/path",
      "http://demo@localhost:18823",
      "http://localhost",
    ]) {
      expect(() => endpoint(url)).toThrow();
    }
    const v = new Float32Array(DIM);
    v[2] = 1;
    const key = cacheKey("store", "document"),
      packet = encode(key, v);
    expect(decode(key, packet)[2]).toBe(1);
    expect(() => decode(cacheKey("store", "query"), packet)).toThrow();
    expect(() => decode(key, packet.subarray(1))).toThrow();
    packet[40] ^= 1;
    expect(() => decode(key, packet)).toThrow();
  });
  it("replays a fixed numeric fixture through both search lanes without falling back", async () => {
    // Basis vectors check plumbing only. They are not semantic scores.
    const root = mkdtempSync(join(tmpdir(), "omnesis-archive-test-"));
    try {
      const docs = tiny().originals.filter((o) => !o.loss);
      const preload = (text, role, index) => {
        const key = cacheKey(text, role);
        const v = new Float32Array(DIM);
        v[index] = 1;
        writeFileSync(join(root, key + ".v1"), encode(key, v));
      };
      for (const [i, doc] of docs.entries()) {
        const chunks = new DocumentChunker().chunk({
          id: doc.id,
          title: doc.title,
          content: doc.body,
          sourceId: doc.source,
          updatedAt: doc.at,
          contentHash: digest(doc.body),
          metadata: { sourceCreatedAt: doc.at, documentType: doc.medium },
        });
        for (const chunk of chunks) preload(chunk.embeddingInput, "document", i);
      }
      preload(question, "query", 0);
      const fingerprints = [];
      for (let i = 0; i < 2; i++) {
        const w = await loadArchive(docs, [question], { cache: root, graph: root });
        try {
          await w.search.search({
            query: question,
            literal: true,
            originalsOnly: true,
            limit: 16,
            timeZone: "UTC",
          });
          expect(w.stats().cacheFills).toBe(0);
          expect(w.stats().engines["vector.skipped"]).toBeUndefined();
          fingerprints.push(w.stats().fingerprint);
        } finally {
          await w.close();
        }
      }
      expect(fingerprints[1]).toBe(fingerprints[0]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("one-use comparison", () => {
  function prepare(directory, packet) {
    writeFileSync(join(directory, "groups.json.gz"), packet);
    writeFileSync(
      join(directory, "manifest.json"),
      JSON.stringify({ groups: 48, views: 96, sha256: digest(packet) }),
    );
    return reserve(directory);
  }
  it("binds the configuration, rejects replacement and consumes before reading", () => {
    const path = mkdtempSync(join(tmpdir(), "omnesis-archive-guard-"));
    try {
      // Public dummy data exercises the guard only. No queries run here.
      const data = gzipSync(JSON.stringify(Array(48).fill(sample[0])));
      const trial = prepare(path, data);
      expect(() => trial.open("left")).toThrow();
      trial.freeze("left");
      expect(() => trial.freeze("left")).toThrow();
      expect(() => trial.open("right")).toThrow();
      expect(() => trial.publish({})).toThrow();
      expect(trial.open("left")).toHaveLength(48);
      expect(() => reserve(path).open("left")).toThrow();
      trial.publish({ count: 48 });
      expect(() => trial.publish({})).toThrow();
      writeFileSync(join(path, "groups.json.gz"), "different data");
      expect(() => reserve(path)).toThrow();
    } finally {
      rmSync(path, { recursive: true, force: true });
    }
  });
  it("does not let a failed run unlock the same comparison", () => {
    const path = mkdtempSync(join(tmpdir(), "omnesis-archive-guard-"));
    try {
      const trial = prepare(path, Buffer.from("corrupt packet"));
      trial.freeze("configuration");
      expect(() => trial.open("configuration")).toThrow();
      expect(() => reserve(path).check("configuration")).toThrow();
    } finally {
      rmSync(path, { recursive: true, force: true });
    }
  });
});
