// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** One owner recall in a disposable gateway database. No provider, model,
 * network, saved search hit, artificial link or answer key drives selection. */
import { createHash } from "node:crypto";
import { CitationReads, type SearchPort } from "@omnesis/agent";
import { createFetchManyTool } from "@omnesis/agent/src/tools/fetch-many.js";
import { recallTool } from "@omnesis/gateway/src/agent/knowledge-recall.js";
import {
  createGatewayDocumentPort,
  createGatewaySearchPort,
} from "@omnesis/gateway/src/agent/ports.js";
import { relatedOriginals } from "@omnesis/gateway/src/brain/knowledge/related-originals.js";
import { DocumentChunker } from "@omnesis/gateway/src/indexer/chunker.js";
import { createIndexDatabase } from "@omnesis/gateway/src/indexer/db.js";
import { DirectDocumentSource } from "@omnesis/gateway/src/indexer/direct-document-source.js";
import { Indexer } from "@omnesis/gateway/src/indexer/indexer.js";
import { LexicalIndex } from "@omnesis/gateway/src/search/lexical-index.js";
import { SearchPipeline } from "@omnesis/gateway/src/search/pipeline.js";
import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { inputs, type Probe } from "./bridges/inputs.mjs";
import { measureWork } from "./bridges/work.mjs";
import { isolate } from "./gateway.mjs";

type Work = ReturnType<typeof measureWork>;
type Rows = ReturnType<typeof inputs>["rows"];
const clock = () => Date.parse("2026-10-03T11:00:00Z");
const digest = (s: string) => createHash("sha256").update(s).digest("hex");

async function replay(rows: Rows, probes: Probe[], limits: number[]) {
  const gatewayDb = createFreshTestMemoryDatabase();
  const indexDb = createIndexDatabase(":memory:");
  try {
    const device = "00000000-0000-4000-8000-000000000001";
    gatewayDb
      .prepare("INSERT INTO devices(id,name,kind,paired_at) VALUES(?, 'Fiction', 'desktop',1)")
      .run(device);
    const source = gatewayDb.prepare(
      "INSERT OR IGNORE INTO sources(id,type,account_id,device_id,created_at,updated_at) VALUES(?, 'synthetic', ?, ?,1,1)",
    );
    const put = gatewayDb.prepare(
      "INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,metadata,source_created_at,source_updated_at,ingested_at,updated_at) VALUES(?, 'synthetic', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    gatewayDb.transaction(() => {
      for (const { id, channel, title, body, at } of rows.values()) {
        const sourceId = "synthetic:" + channel;
        source.run(sourceId, channel, device);
        put.run(
          id,
          sourceId,
          id,
          title,
          body,
          digest(body),
          JSON.stringify({ documentType: "file", sourceCreatedAt: at }),
          at,
          at,
          at,
          at,
        );
      }
    })();
    const writer = new Indexer(
      indexDb,
      new DirectDocumentSource(gatewayDb),
      new DocumentChunker(),
      null,
      { betweenPageSleepMs: 0 },
    );
    const { indexed, errors } = await writer.reindexMissing();
    if (errors || indexed !== rows.size) throw Error("Incomplete synthetic index");
    const pipeline = new SearchPipeline({ indexDb });
    pipeline.setGatewayDb(gatewayDb);
    pipeline.setLexicalRanker(LexicalIndex.build(indexDb, { shared: true }));
    const runSearch = pipeline.search.bind(pipeline);
    pipeline.search = (query, auth, options) =>
      runSearch(
        {
          ...query,
          temporal: { ...query.temporal, referenceTime: new Date(clock()).toISOString() },
        },
        auth,
        options,
      );
    const search = createGatewaySearchPort(pipeline, undefined, gatewayDb);
    const port = createGatewayDocumentPort(gatewayDb);

    async function run(question: string, limit: number, active: boolean) {
      const queries: string[] = [];
      const hits = new Set<string>();
      const counted: SearchPort = {
        ...search,
        async search(input, signal) {
          if (!input.literal || !input.originalsOnly || input.limit !== 16)
            throw Error("Unexpected search");
          queries.push(input.query);
          const result = await search.search(input, signal);
          for (const r of result.results) hits.add(r.documentId);
          return result;
        },
      };
      let failure: unknown;
      let relatedMs = 0;
      let proposal: string[] = [];
      let measure: (() => Work) | undefined;
      const receipts = new CitationReads();
      const tool = recallTool(
        counted,
        createFetchManyTool({ port, citationReads: receipts }),
        () => true,
        async (ids, focus, signal) => {
          const t = performance.now();
          try {
            // The control requests only structural links. Both arms retain
            // title-code searches and ordinary shared evidence.
            if (active && focus?.direct) measure = () => measureWork(gatewayDb, ids, focus);
            const result = relatedOriginals(gatewayDb, ids, active ? focus : undefined, () =>
              signal.throwIfAborted(),
            );
            for (const link of result)
              if (link.edge === "mention")
                proposal = [
                  link.from,
                  ...(link.via ? [link.via.documentId] : []),
                  link.ref.documentId,
                ];
            return result;
          } catch (e) {
            failure = e;
            throw e;
          } finally {
            relatedMs += performance.now() - t;
          }
        },
        clock,
        receipts,
      );
      const ctx = {
        sessionId: "owner",
        messageId: "probe",
        caller: { kind: "operator" as const },
        timeZone: "UTC",
      };
      const start = performance.now();
      const result = await tool.invoke({ question, limit }, ctx);
      const elapsed = performance.now() - start;
      if (failure) throw failure;
      const reads = receipts.snapshot(ctx);
      if (
        result.kind !== "document.batch" ||
        reads.length !== result.items.length ||
        reads.length > limit
      )
        throw Error("Invalid delivery " + result.kind);
      const opened = new Map<string, string>();
      for (const item of result.items) {
        if (item.kind !== "document" || typeof item.document.content !== "string")
          throw Error("Unreadable result");
        const id = item.ref.documentId;
        const row = rows.get(id);
        const receipt = reads.find((r) => r.documentId === id);
        const text = item.document.content;
        if (
          !row ||
          !receipt ||
          receipts.deliveredSourceRevision(ctx, id) !== digest(row.body) ||
          (receipt.full
            ? row.body !== text
            : !receipt.spans.some(
                (s) =>
                  s.length === text.length &&
                  row.body.slice(s.offset, s.offset + s.length) === text,
              ))
        )
          throw Error("Missing or stale read receipt or excerpt");
        opened.set(id, text);
      }
      return { opened, hits, queries, elapsed, relatedMs, proposal, measure };
    }
    const pairs: Pair[] = [];
    for (const limit of limits) {
      for (const [i, q] of probes.entries()) {
        const first = i % 2 === 0;
        const a = await run(q.question, limit, first);
        const b = await run(q.question, limit, !first);
        if (
          JSON.stringify(a.queries) !== JSON.stringify(b.queries) ||
          JSON.stringify([...a.hits]) !== JSON.stringify([...b.hits])
        )
          throw Error("Unpaired candidate pools");
        const score = (arm: typeof a) => {
          const found = [...q.required]
            .filter(([id, anchor]) => arm.opened.get(id)?.includes(anchor))
            .map(([id]) => id);
          const ids = [...arm.opened.keys()];
          return {
            ids,
            found,
            all: found.length === q.required.size,
            decoys: ids.filter((id) => q.distractors.has(id)),
            chars: [...arm.opened.values()].join("").length,
            elapsed: arm.elapsed,
            relatedMs: arm.relatedMs,
          };
        };
        pairs.push({
          limit,
          q,
          proposal: first ? a.proposal : b.proposal,
          work: (first ? a : b).measure?.(),
          lookups: a.queries.length,
          hits: a.hits,
          before: score(first ? b : a),
          after: score(first ? a : b),
        });
      }
    }
    return pairs;
  } finally {
    gatewayDb.close();
    indexDb.close();
  }
}
type Arm = {
  ids: string[];
  found: string[];
  all: boolean;
  decoys: string[];
  chars: number;
  elapsed: number;
  relatedMs: number;
};
type Pair = {
  limit: number;
  proposal: string[];
  work?: Work;
  q: Probe;
  lookups: number;
  hits: Set<string>;
  before: Arm;
  after: Arm;
};

function report(rows: Pair[]) {
  const sum = (f: (pair: Pair) => number) => rows.reduce((total, r) => total + f(r), 0);
  const delta = (a: string[], b: string[]) => a.filter((id) => !b.includes(id));
  function arm(which: "before" | "after") {
    return {
      all: sum((p) => Number(p[which].all)),
      matched: sum((p) => p[which].found.length),
      outsideSearch: sum((p) => p[which].found.filter((id) => !p.hits.has(id)).length),
      opened: sum((p) => p[which].ids.length),
      decoys: sum((p) => p[which].decoys.length),
      chars: sum((p) => p[which].chars),
    };
  }
  return {
    count: rows.length,
    required: sum((p) => p.q.required.size),
    lookupsPerArm: sum((p) => p.lookups),
    before: arm("before"),
    after: arm("after"),
    proposed: sum((p) => Number(p.proposal.length > 0)),
    unrelated: sum((p) => Number(p.proposal.some((id) => !p.q.required.has(id)))),
    changed: sum(({ before: b, after: a }) => Number(b.ids.join() !== a.ids.join())),
    added: sum(({ before: b, after: a }) => delta(a.ids, b.ids).length),
    useful: sum(({ before: b, after: a }) => delta(a.found, b.found).length),
    lost: sum(({ before: b, after: a }) => delta(b.found, a.found).length),
    introducedDecoys: sum(({ before: b, after: a }) => delta(a.decoys, b.decoys).length),
  };
}

// A full answer in both worlds can come from opening both options.
// The stricter count demands that the unrelated branch stay closed.
function forks(rows: Pair[]) {
  const pairs = Map.groupBy(
    rows.filter((row) => row.q.kind === "fork"),
    (row) => row.q.id,
  );
  function outcome(which: "before" | "after") {
    let complete = 0;
    let exclusive = 0;
    for (const pair of pairs.values()) {
      if (pair.length !== 2 || pair[0]!.q.question !== pair[1]!.q.question)
        throw Error("Unpaired fork");
      if (!pair.every((p) => p[which].all)) continue;
      complete++;
      if (
        pair.every((p, i) =>
          p[which].ids.every((id) => p.q.required.has(id) || !pair[1 - i]!.q.required.has(id)),
        )
      )
        exclusive++;
    }
    return { complete, exclusive };
  }
  return { count: pairs.size, before: outcome("before"), after: outcome("after") };
}

function times(rows: Pair[]) {
  const percentiles = (metric: (p: Pair) => number) => {
    const xs = rows.map(metric).sort((a, b) => a - b);
    return [0.5, 0.95].map((p) => Number(xs[Math.ceil(xs.length * p) - 1]!.toFixed(3)));
  };
  return {
    baselineMs: percentiles((p) => p.before.elapsed),
    activeMs: percentiles((p) => p.after.elapsed),
    baselineRelatedMs: percentiles((p) => p.before.relatedMs),
    activeRelatedMs: percentiles((p) => p.after.relatedMs),
  };
}

const restore = isolate();
try {
  const limits = [3, 4, 6];
  const first = inputs("base");
  const noise = inputs("noise");
  const filed = inputs("filed");
  const pairs = [
    ...(await replay(filed.rows, filed.probes, limits)),
    ...(await replay(noise.rows, noise.probes, limits)),
    ...(await replay(first.rows, first.probes, limits)),
  ];
  for (const q of first.probes.filter((p) => p.kind === "fork")) {
    const second = inputs({ fork: q.id });
    const changes = [...second.rows].filter(
      ([id, row]) => JSON.stringify(row) !== JSON.stringify(first.rows.get(id)),
    );
    if (changes.length !== 1 || second.rows.size !== first.rows.size || second.probes.length !== 1)
      throw Error("A fork must change exactly one record");
    pairs.push(...(await replay(second.rows, second.probes, limits)));
  }
  for (const limit of limits) {
    const rows = pairs.filter((p) => p.limit === limit);
    const lanes = new Set(rows.map((p) => p.q.kind));
    const details = Object.fromEntries(
      [...lanes].map((k) => [k, report(rows.filter((p) => p.q.kind === k))]),
    );
    const operations: (keyof Work)[] = [
      "prefixQueries",
      "sourceSlots",
      "rawMatches",
      "bodyLookups",
      "bodyBytes",
    ];
    const work = Object.fromEntries(
      operations.map((key) => {
        const costs = rows.map((row) => row.work?.[key] ?? 0);
        return [key, { total: costs.reduce((a, b) => a + b, 0), peak: Math.max(...costs) }];
      }),
    );
    if (!work.prefixQueries?.total || !work.bodyLookups?.total)
      throw Error("Missing work instrumentation");
    const inspect = process.argv.includes("--detail")
      ? rows
          .filter((p) => p.q.kind !== "control" || p.before.ids.join() !== p.after.ids.join())
          .map(({ q, hits, before, after, proposal }) => {
            const brief = (a: Arm) =>
              a.ids
                .map((id) =>
                  q.required.has(id)
                    ? (hits.has(id) ? "+" : "*") + [...q.required.keys()].indexOf(id)
                    : q.distractors.has(id)
                      ? "-"
                      : "·",
                )
                .join(" ");
            return [q.kind, q.id, brief(before), brief(after), proposal.length];
          })
      : undefined;
    process.stdout.write(
      JSON.stringify({
        limit,
        documents: first.rows.size,
        details,
        total: report(rows),
        forks: forks(rows),
        timing: times(rows),
        work,
        inspect,
      }) + "\n",
    );
  }
} finally {
  restore();
}
