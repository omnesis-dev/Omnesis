// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** One owner recall in a disposable gateway database. No provider, model,
 * network, saved search hit, artificial link or answer key drives selection. */
import { createHash } from "node:crypto";
import {
  CitationReads,
  serializeToolResultForModel,
  type SearchPort,
  type ToolContext,
} from "@omnesis/agent";
import { createAnnotateManyTool } from "@omnesis/agent/src/tools/annotate-many.js";
import { createFetchManyTool } from "@omnesis/agent/src/tools/fetch-many.js";
import { recallTool } from "@omnesis/gateway/src/agent/knowledge-recall.js";
import {
  createGatewayDocumentPort,
  createGatewaySearchPort,
} from "@omnesis/gateway/src/agent/ports.js";
import {
  relatedOriginals,
  type LinkedOriginal,
  type RecallFocus,
} from "@omnesis/gateway/src/brain/knowledge/related-originals.js";
import { referencePairCheck } from "@omnesis/gateway/src/brain/knowledge/indexed-reference.js";
import { DocumentChunker } from "@omnesis/gateway/src/indexer/chunker.js";
import { createIndexDatabase } from "@omnesis/gateway/src/indexer/db.js";
import { DirectDocumentSource } from "@omnesis/gateway/src/indexer/direct-document-source.js";
import { Indexer } from "@omnesis/gateway/src/indexer/indexer.js";
import { LexicalIndex } from "@omnesis/gateway/src/search/lexical-index.js";
import { SearchPipeline } from "@omnesis/gateway/src/search/pipeline.js";
import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { type inputs } from "./inputs.mjs";
import { measureWork } from "./work.mjs";
type Work = ReturnType<typeof measureWork>;
type Rows = ReturnType<typeof inputs>["rows"];
const digest = (s: string) => createHash("sha256").update(s).digest("hex");

type Extend = (
  ids: string[],
  focus: RecallFocus | undefined,
  existing: LinkedOriginal[],
) => LinkedOriginal[];
export async function openLibrary(rows: Rows, at = Date.parse("2026-10-03T11:00:00Z")) {
  const clock = () => at;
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

    async function run(
      question: string,
      limit: number,
      active: boolean,
      extend?: Extend,
      includeLeads = false,
      subjects?: string[],
      withTopic = true,
    ) {
      const queries: string[] = [];
      const hits = new Set<string>();
      const verify = referencePairCheck(indexDb);
      let probes = 0;
      let veto = false;
      const counted: SearchPort = {
        ...search,
        indexedReferencePairs(first, second) {
          probes++;
          const ok = verify(first, second);
          if (!ok) veto = true;
          return ok;
        },
        async search(input, signal) {
          if (!input.literal || !input.originalsOnly || input.limit !== 16)
            throw Error("Unexpected search");
          queries.push(input.query);
          const result = await search.search(input, signal);
          for (const r of result.results) hits.add(r.documentId);
          return result;
        },
      };
      // The comparison withholds only the optional page capability.
      // Every search, structural link and delivery check still runs.
      if (!withTopic) delete counted.recallPageCurrent;
      let failure: unknown;
      let relatedMs = 0;
      let proposal: string[] = [];
      let measure: ((omitComparison?: boolean) => Work) | undefined;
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
            if (active && focus?.direct) {
              const { candidates } = focus.direct;
              measure = (omitComparison = false) =>
                measureWork(
                  gatewayDb,
                  ids,
                  omitComparison ? { ...focus, direct: { candidates } } : focus,
                );
            }
            const result = relatedOriginals(gatewayDb, ids, active ? focus : undefined, () =>
              signal.throwIfAborted(),
            );
            if (extend) result.push(...extend(ids, focus, result));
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
      const publication: NonNullable<ToolContext["citationPublication"]> = {};
      const ctx = {
        citationPublication: publication,
        sessionId: "owner",
        messageId: "probe",
        caller: { kind: "operator" as const },
        timeZone: "UTC",
      };
      const start = performance.now();
      const result = await tool.invoke({ question, limit, includeLeads, subjects }, ctx);
      if (publication.check?.()) throw Error("Recall failed at publication");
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
      const serialized = serializeToolResultForModel(result, { timeZone: ctx.timeZone });
      return {
        opened,
        hits,
        queries,
        elapsed,
        relatedMs,
        proposal,
        measure,
        probes,
        veto,
        batch: result,
        serialized,
        bytes: Buffer.byteLength(serialized),
        leads: result.unopened ?? [],
        // Optional offline scoring of a proposed citation batch against
        // exactly the receipts produced by this read. No inferred receipts
        // from the key or a second document fetch.
        async verifyAnnotations(annotations: Array<{ documentId: string; quote: string }>) {
          if (!annotations.length) return false;
          const cite = createAnnotateManyTool({
            port,
            citationReads: receipts,
            checkOwnerQuotes: () => true,
            originalsCurrent: counted.originalsCurrent,
          });
          const delivery: NonNullable<ToolContext["citationPublication"]> = {};
          const checked = await cite.invoke(
            { annotations },
            { ...ctx, requireCitationRead: true, citationPublication: delivery },
          );
          if (!delivery.check || delivery.check() || checked.kind !== "annotate.batch")
            return false;
          return (
            checked.items.length === annotations.length &&
            checked.items.every(
              (item, i) =>
                item.kind === "annotate.recorded" &&
                item.documentId === annotations[i]!.documentId &&
                item.quote === annotations[i]!.quote,
            )
          );
        },
      };
    }

    return {
      gatewayDb,
      run,
      close() {
        gatewayDb.close();
        indexDb.close();
      },
    };
  } catch (error) {
    gatewayDb.close();
    indexDb.close();
    throw error;
  }
}
