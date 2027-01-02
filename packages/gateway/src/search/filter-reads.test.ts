// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The reads that resolve a search's `source:` and person filters: each returns
 * what the reads it replaced returned (the `SELECT DISTINCT` over every
 * document's source pair, and a bucket-by-bucket intersection of
 * `resolvePersonDocIds`), the source read seeks rather than scans, and the
 * pipeline makes both through its port, not on the gateway handle, with the
 * same results and notices.
 */

import { randomUUID } from "node:crypto";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { computeContentHash } from "@omnesis/core";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import {
  createIndexDatabase,
  EMBEDDING_DIM,
  setIndexedDocument,
  upsertChunks,
} from "../indexer/db.js";
import { directReadPort } from "../scheduler/read-port.js";
import { IoOps } from "../scheduler/io-ops.js";
import {
  documentSourceEntries,
  SEARCH_FILTER_READS,
  type SearchFilterReads,
} from "./filter-reads.js";
import {
  personFilterDocumentIds,
  resolvePersonDocIds,
  type PersonFilterBucket,
  type PersonFilterDocuments,
} from "./person-filter.js";
import { SearchPipeline } from "./pipeline.js";
import { closeTempDb } from "./test-utils.js";

const NOW = "2025-02-01T10:00:00Z";
const FROM = ["sender", "author", "owner"];
const TO = ["recipient", "attendee"];

let gateway: Database.Database;
let index: Database.Database;

beforeEach(() => {
  gateway = createFreshTestDatabase(
    fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`),
  );
  index = createIndexDatabase(fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`));
});

afterEach(() => {
  closeTempDb(index);
  closeTempDb(gateway);
});

function addDocument(id: string, providerId: string, sourceId: string, indexed = true): void {
  const content = `# Notes ${id}\n\n---\n\nThe invented quarterly budget review ${id} covers venue and schedule.`;
  const hash = computeContentHash(content);
  gateway
    .prepare(
      `INSERT INTO documents (id,provider_id,source_id,external_id,title,content,content_hash,
         extracted_content_hash,metadata,source_created_at,source_updated_at,ingested_at,updated_at)
       VALUES (?,?,?,?,'Notes',?,?,?,'{"documentType":"email"}',?,?,?,?)`,
    )
    .run(id, providerId, sourceId, id, content, hash, hash, NOW, NOW, NOW, NOW);
  if (!indexed) return;
  upsertChunks(index, [
    {
      id: `chunk-${id}`,
      documentId: id,
      chunkIndex: 0,
      content,
      embedding: new Float32Array(EMBEDDING_DIM),
      sourceId,
      documentType: "email",
      title: "Notes",
      sourceCreatedAt: NOW,
    },
  ]);
  setIndexedDocument(index, id, hash, 1);
}

function addPerson(id: string, mergedInto: string | null = null): void {
  gateway
    .prepare(
      `INSERT INTO people (id,canonical_name,merged_into,source,first_seen,last_seen,created_at,updated_at)
       VALUES (?,?,?,'extracted',?,?,?,?)`,
    )
    .run(id, `Person ${id}`, mergedInto, NOW, NOW, NOW, NOW);
}

function link(documentId: string, personId: string, role: string): void {
  gateway
    .prepare("INSERT INTO document_people (document_id,person_id,role) VALUES (?,?,?)")
    .run(documentId, personId, role);
}

/** The read the source entries replaced, verbatim. */
function distinctSourcePairs(db: Database.Database) {
  return db
    .prepare<[], { provider_id: string; source_id: string }>(
      `SELECT DISTINCT provider_id, source_id FROM documents`,
    )
    .all()
    .map((r) => ({ id: r.source_id, providerId: r.provider_id }));
}

/** The bucket loop the person read replaced, as the pipeline ran it on this thread. */
function bucketLoop(
  db: Database.Database,
  buckets: readonly PersonFilterBucket[],
): PersonFilterDocuments {
  let intersection: Set<string> | undefined;
  for (let i = 0; i < buckets.length; i++) {
    const docIds = resolvePersonDocIds(db, buckets[i].personIds, buckets[i].roles);
    if (docIds.length === 0) return { documentIds: [], emptyBucket: i };
    if (intersection === undefined) intersection = new Set(docIds);
    else {
      const next = new Set<string>();
      for (const id of docIds) if (intersection.has(id)) next.add(id);
      intersection = next;
      if (intersection.size === 0) return { documentIds: [], emptyBucket: null };
    }
  }
  return { documentIds: intersection ? [...intersection] : [], emptyBucket: null };
}

/**
 * Invented sources: two providers whose ids share a prefix, a type with two
 * accounts, a vault whose id is a prefix of another's, and a source whose
 * documents are spread across the rowid range.
 */
function addSources(perSource: number): void {
  const sources: Array<[string, string]> = [
    ["google:maya@example.com", "gmail:maya@example.com"],
    ["google:maya@example.com", "gcal:maya@example.com"],
    ["google:jamie@example.org", "gmail:jamie@example.org"],
    ["google-extra:local", "google-extra:local"],
    ["obsidian:vault", "obsidian-notes:vault"],
    ["obsidian:vault2", "obsidian-notes:vault2"],
    ["apple", "apple-notes:local"],
  ];
  // One transaction per database: a commit per row would wait on the disk
  // thousands of times, which on a slow disk outlasts the test.
  const add = () => {
    for (let i = 0; i < perSource; i++)
      for (const [providerId, sourceId] of sources)
        addDocument(`${sourceId}#${i}`, providerId, sourceId, i < 3);
  };
  index.transaction(() => gateway.transaction(add)())();
}

describe("documentSourceEntries", () => {
  test("an empty corpus has no sources", () => {
    expect(documentSourceEntries(gateway)).toEqual([]);
    expect(distinctSourcePairs(gateway)).toEqual([]);
  });

  test.each([1, 5, 400])(
    "returns the distinct pairs, in the same order, with %i documents per source",
    (perSource) => {
      addSources(perSource);
      const entries = documentSourceEntries(gateway);
      expect(entries).toHaveLength(7);
      expect(entries).toStrictEqual(distinctSourcePairs(gateway));
    },
  );

  test("a source with one document among many is still found", () => {
    addSources(200);
    addDocument("lone", "fictional", "archive:fictional", false);
    expect(documentSourceEntries(gateway)).toStrictEqual(distinctSourcePairs(gateway));
  });

  test("seeks the source index instead of scanning it", () => {
    const plans: string[] = [];
    const prepare = gateway.prepare.bind(gateway);
    const spy = ((sql: string) => {
      plans.push(
        ...(
          prepare(`EXPLAIN QUERY PLAN ${sql}`).all(
            ...Array.from(sql.matchAll(/\?/g), () => "x"),
          ) as { detail: string }[]
        ).map((row) => row.detail),
      );
      return prepare(sql);
    }) as typeof gateway.prepare;
    addSources(2);
    documentSourceEntries({ prepare: spy } as unknown as Database.Database);
    expect(plans).toEqual([
      "SCAN documents USING COVERING INDEX idx_documents_source",
      "SEARCH documents USING COVERING INDEX idx_documents_source (provider_id=? AND source_id>?)",
      "SEARCH documents USING COVERING INDEX idx_documents_source (provider_id>?)",
    ]);
  });
});

describe("personFilterDocumentIds", () => {
  beforeEach(() => {
    addSources(30);
    // A merge chain (older → old → canonical) that collapseTransitiveChains
    // has not flattened yet, and a second canonical.
    addPerson("maya");
    addPerson("maya-old", "maya");
    addPerson("maya-older", "maya-old");
    addPerson("jamie");
    addPerson("nobody-docs");
    addPerson("solo");
    let n = 0;
    for (const { id } of gateway.prepare<[], { id: string }>("SELECT id FROM documents").all()) {
      n++;
      if (n % 2 === 0) link(id, "maya", "sender");
      if (n % 3 === 0) link(id, "maya-old", "recipient");
      if (n % 5 === 0) link(id, "maya-older", "author");
      if (n % 7 === 0) link(id, "jamie", "recipient");
      if (n % 11 === 0) link(id, "jamie", "sender");
      if (n === 1) link(id, "solo", "sender");
    }
  });

  const cases: Array<[string, PersonFilterBucket[]]> = [
    ["one bucket, any role", [{ personIds: ["jamie"] }]],
    ["one bucket, a role", [{ personIds: ["jamie"], roles: TO }]],
    ["a merge chain", [{ personIds: ["maya"] }]],
    ["a merge chain, a role only a merged-away member has", [{ personIds: ["maya"], roles: TO }]],
    ["refs ORed in one bucket", [{ personIds: ["maya", "jamie"], roles: FROM }]],
    [
      "two buckets intersected",
      [
        { personIds: ["maya"], roles: FROM },
        { personIds: ["jamie"], roles: TO },
      ],
    ],
    ["the first bucket empty", [{ personIds: ["nobody-docs"] }, { personIds: ["jamie"] }]],
    ["a later bucket empty", [{ personIds: ["jamie"] }, { personIds: ["nobody-docs"] }]],
    [
      "an intersection that empties before an empty bucket",
      [{ personIds: ["jamie"] }, { personIds: ["solo"] }, { personIds: ["nobody-docs"] }],
    ],
    ["a person who does not exist", [{ personIds: ["unknown"] }]],
  ];

  test.each(cases)("%s: the same documents, in the same order", (_label, buckets) => {
    const resolved = personFilterDocumentIds(gateway, buckets);
    expect(resolved).toStrictEqual(bucketLoop(gateway, buckets));
  });

  test("the fixture reaches every outcome", () => {
    const outcome = (buckets: PersonFilterBucket[]) => personFilterDocumentIds(gateway, buckets);
    expect(outcome(cases[0][1]).documentIds.length).toBeGreaterThan(20);
    expect(outcome(cases[3][1]).documentIds.length).toBeGreaterThan(0);
    expect(outcome(cases[6][1])).toEqual({ documentIds: [], emptyBucket: 0 });
    expect(outcome(cases[7][1])).toEqual({ documentIds: [], emptyBucket: 1 });
    expect(outcome(cases[8][1])).toEqual({ documentIds: [], emptyBucket: null });
  });
});

describe("a search resolves its filters through the port", () => {
  /** A port on a connection of its own, as the io worker holds, recording each read. */
  function recording(fail = false) {
    const worker = new Database(gateway.name, { readonly: true });
    const direct = directReadPort(SEARCH_FILTER_READS, worker);
    const calls: string[] = [];
    const port: SearchFilterReads = {
      documentSourceEntries: () => {
        calls.push("documentSourceEntries");
        return fail
          ? Promise.reject(new Error("io-worker shutting down"))
          : direct.documentSourceEntries();
      },
      personFilterDocumentIds: (buckets) => {
        calls.push("personFilterDocumentIds");
        return fail
          ? Promise.reject(new Error("io-worker shutting down"))
          : direct.personFilterDocumentIds(buckets);
      },
    };
    return { calls, port, close: () => worker.close() };
  }

  /** The statements prepared on the gateway handle from here on. */
  function preparedOnGateway(): string[] {
    const prepared: string[] = [];
    const prepare = gateway.prepare.bind(gateway);
    gateway.prepare = ((sql: string) => {
      prepared.push(sql);
      return prepare(sql);
    }) as typeof gateway.prepare;
    return prepared;
  }

  const FILTER_SQL = /document_people|provider_id, source_id FROM documents/;

  function pipeline(): SearchPipeline {
    const p = new SearchPipeline({
      indexDb: index,
      queryEnricher: {
        resolvePersonIds: (ref) => (ref === "typo" ? [] : [ref]),
        getSelfPersonId: () => "maya",
      },
    });
    p.setGatewayDb(gateway);
    return p;
  }

  beforeEach(() => {
    addSources(4);
    addPerson("maya");
    addPerson("maya-old", "maya");
    addPerson("jamie");
    addPerson("nobody-docs");
    for (const sourceId of ["gmail:maya@example.com", "gcal:maya@example.com"])
      for (let i = 0; i < 3; i++) link(`${sourceId}#${i}`, i ? "maya-old" : "maya", "sender");
    link("gmail:jamie@example.org#0", "jamie", "recipient");
    link("gmail:maya@example.com#1", "jamie", "recipient");
  });

  const queries = [
    ["no filter", "budget review", []],
    ["an exact source", "source:gmail:maya@example.com budget", ["documentSourceEntries"]],
    ["a bare source type", "source:gmail budget", ["documentSourceEntries"]],
    ["a provider id", "source:google:maya@example.com budget", ["documentSourceEntries"]],
    ["a bare provider type", "source:google budget", ["documentSourceEntries"]],
    ["a source nothing matches", "source:nope budget", ["documentSourceEntries"]],
    ["a vault prefix", "source:obsidian-notes:vault budget", ["documentSourceEntries"]],
    ["a person through a merge", "from:maya budget", ["personFilterDocumentIds"]],
    ["me", "from:me budget", ["personFilterDocumentIds"]],
    ["two people intersected", "from:maya to:jamie budget", ["personFilterDocumentIds"]],
    ["a person with no documents", "with:nobody-docs budget", ["personFilterDocumentIds"]],
    ["a person in no role asked for", "to:maya budget", ["personFilterDocumentIds"]],
    ["an unresolved person", "from:typo budget", []],
    [
      "an unresolved ref beside a resolved one",
      "from:typo from:jamie budget",
      ["personFilterDocumentIds"],
    ],
    [
      "a source and a person",
      "source:gcal from:maya budget",
      ["documentSourceEntries", "personFilterDocumentIds"],
    ],
    ["a person without text", "from:maya", ["personFilterDocumentIds"]],
  ] as const;

  test.each(queries)(
    "%s: the same results and notices, with the filter reads made on the port",
    async (_label, text, reads) => {
      const expected = await pipeline().search({ text, limit: 20 });
      const p = pipeline();
      const { calls, port, close } = recording();
      p.setFilterReads(port);
      const prepared = preparedOnGateway();
      try {
        const actual = await p.search({ text, limit: 20 });
        expect(actual.results).toEqual(expected.results);
        expect(actual.notices).toEqual(expected.notices);
        expect(calls).toEqual(reads);
        expect(prepared.filter((sql) => FILTER_SQL.test(sql))).toEqual([]);
      } finally {
        close();
      }
    },
  );

  test("the fixture's searches reach results, expansions and every person notice", async () => {
    const p = pipeline();
    const search = (text: string) => p.search({ text, limit: 20 });
    expect((await search("source:gmail budget")).results.length).toBeGreaterThan(0);
    expect((await search("source:google budget")).notices).toContainEqual(
      expect.objectContaining({
        filter: "source",
        level: "info",
        message: expect.stringContaining(
          "3 sources: gmail:jamie@example.org, gcal:maya@example.com, gmail:maya@example.com.",
        ),
      }),
    );
    expect((await search("source:nope budget")).notices).toContainEqual(
      expect.objectContaining({ filter: "source", level: "error", token: "source:nope" }),
    );
    const merged = await search("from:maya budget");
    expect(new Set(merged.results.map((r) => r.documentId))).toEqual(
      new Set([
        "gmail:maya@example.com#0",
        "gmail:maya@example.com#1",
        "gmail:maya@example.com#2",
        "gcal:maya@example.com#0",
        "gcal:maya@example.com#1",
        "gcal:maya@example.com#2",
      ]),
    );
    expect((await search("from:maya to:jamie budget")).results.map((r) => r.documentId)).toEqual([
      "gmail:maya@example.com#1",
    ]);
    expect((await search("to:maya budget")).notices).toContainEqual(
      expect.objectContaining({ filter: "person", level: "info", token: "to:maya" }),
    );
  });

  test("a failed read on the worker reads on this thread instead of failing the search", async () => {
    for (const text of ["source:gmail budget", "from:maya budget"]) {
      const expected = await pipeline().search({ text, limit: 20 });
      const p = pipeline();
      const { calls, port, close } = recording(true);
      p.setFilterReads(port);
      try {
        const actual = await p.search({ text, limit: 20 });
        expect(calls.length).toBe(1);
        expect(actual.results).toEqual(expected.results);
        expect(actual.notices).toEqual(expected.notices);
      } finally {
        close();
      }
    }
  });

  test.each(["source:gmail budget", "from:maya budget"])(
    "%s: a caller who gives up while the read is on the worker gets its reason",
    async (text) => {
      const p = pipeline();
      const controller = new AbortController();
      const reason = new Error("caller gave up");
      const { port, close } = recording();
      p.setFilterReads({
        documentSourceEntries: async () => {
          const entries = await port.documentSourceEntries();
          controller.abort(reason);
          return entries;
        },
        personFilterDocumentIds: async (buckets) => {
          const resolved = await port.personFilterDocumentIds(buckets);
          controller.abort(reason);
          return resolved;
        },
      });
      try {
        await expect(
          p.search({ text, limit: 20 }, undefined, { signal: controller.signal }),
        ).rejects.toBe(reason);
      } finally {
        close();
      }
    },
  );

  test("a search without the gateway database makes no filter reads", async () => {
    const p = new SearchPipeline({
      indexDb: index,
      queryEnricher: { resolvePersonIds: (ref) => [ref], getSelfPersonId: () => null },
    });
    const { calls, port, close } = recording();
    p.setFilterReads(port);
    try {
      await p.search({ text: "source:gmail from:maya budget", limit: 20 });
      expect(calls).toEqual([]);
    } finally {
      close();
    }
  });

  test("both reads are user-priority io ops", () => {
    for (const name of ["io.documentSourceEntries", "io.personFilterDocumentIds"]) {
      expect(IoOps.get(name)?.runner, name).toBe("io");
      expect(IoOps.get(name)?.priority, name).toBe("user");
    }
  });
});
