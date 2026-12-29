// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import {
  CitationReads,
  createAnnotateTool,
  serializeToolResultForModel,
  type SearchPort,
  type ToolContext,
} from "@omnesis/agent";
import { PendingDocumentReads } from "@omnesis/agent/src/pending-document-reads.js";
import { createFetchManyTool } from "@omnesis/agent/src/tools/fetch-many.js";
import { assertNever } from "@omnesis/core";
import { ProviderId, SourceId } from "@omnesis/types";
import {
  createGatewayDocumentPort,
  createGatewaySearchPort,
} from "@omnesis/gateway/src/agent/ports.js";
import { recallTool } from "@omnesis/gateway/src/agent/knowledge-recall.js";
import { ReturningEvidence } from "@omnesis/gateway/src/agent/returning-evidence.js";
import { originalFence } from "@omnesis/gateway/src/agent/returning-store.js";
import {
  relatedOriginals,
  type RelatedOriginals,
} from "@omnesis/gateway/src/brain/knowledge/related-originals.js";
import { upsertDocuments } from "@omnesis/gateway/src/data/repositories/DocumentRepository.js";
import { createIndexDatabase, upsertChunks } from "@omnesis/gateway/src/indexer/db.js";
import { SearchPipeline } from "@omnesis/gateway/src/search/pipeline.js";
import { LexicalIndex } from "@omnesis/gateway/src/search/lexical-index.js";
import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { credit, type Change, type Entry, type Episode } from "./histories.mjs";

export type Engine = "memory" | "fts5";
const epoch = Date.parse("2026-10-21T12:00:00Z");
const source = (index: number) => "fiction:source" + (index % 4);

export function fixture(episode: Episode, engine: Engine, others: Episode[]) {
  const db = createFreshTestMemoryDatabase();
  const index = createIndexDatabase(":memory:");
  const close = () => {
    index.close();
    db.close();
  };
  const pipeline = new SearchPipeline({ indexDb: index });
  const refresh = () => {
    if (engine === "memory") pipeline.setLexicalRanker(LexicalIndex.build(index));
  };
  let clock = epoch - 60000;
  function insert(
    indexInBundle: number,
    [title, content]: Entry,
    via = source(indexInBundle),
    age = 10 + indexInBundle,
    stream = "",
  ) {
    const at = new Date(epoch - age * 3600000).toISOString();
    const externalId = "r" + indexInBundle;
    upsertDocuments(
      db,
      [
        {
          externalId,
          providerId: ProviderId("fiction"),
          sourceId: SourceId(via),
          title,
          content,
          contentHash: createHash("sha256").update(content).digest("hex"),
          sourceCreatedAt: at,
          sourceUpdatedAt: at,
          metadata: { documentType: "file" },
        },
      ],
      { streams: { [via]: stream } },
    );
    const { id } = db
      .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id=?")
      .get(externalId)!;
    // Stamp each intervention in the same virtual time as the handoff
    // between reads. Preserve the earlier ingestion date on a rewrite.
    const entered = new Date(clock).toISOString();
    db.prepare(
      `UPDATE documents SET ingested_at=CASE WHEN ingested_at=updated_at THEN ?
      ELSE ingested_at END,updated_at=? WHERE id=?`,
    ).run(entered, entered, id);
    upsertChunks(index, [
      {
        id: "chunk" + indexInBundle,
        documentId: id,
        chunkIndex: 0,
        content,
        title,
        sourceId: via,
        documentType: "file",
        sourceCreatedAt: at,
        embedding: null,
      },
    ]);
    return id;
  }
  try {
    // Serial positions, ages and source assignment are independent of the
    // requested pair. Only the synthetic gateway sees the original documents.
    const rows = [episode, ...others].flatMap((s) => s.records).map((r, i) => insert(i, r));
    clock = epoch;
    refresh();
    const [a, b] = episode.witnesses;
    const anchor = rows[a]!,
      peer = rows[b]!;
    const cache = new ReturningEvidence(() => clock);
    const documents = createGatewayDocumentPort(db);
    const raw = createGatewaySearchPort(pipeline, undefined, db);
    let searches = 0;
    const port: SearchPort = {
      ...raw,
      search: (...args) => {
        searches++;
        return raw.search(...args);
      },
    };
    const related: RelatedOriginals = async (seed, focus, signal) =>
      relatedOriginals(db, seed, focus, () => signal.throwIfAborted());
    const citations = new CitationReads();
    const fetch = createFetchManyTool({ port: documents, citationReads: citations });
    const annotate = createAnnotateTool({
      port: documents,
      citationReads: citations,
      checkOwnerQuotes: () => true,
    });
    const ownerClock = () => clock;
    let count = 0;

    function turn(question: string, callerId: string, experience?: ReturningEvidence) {
      const frame = { sessionId: "room-" + ++count, messageId: "ask-" + count };
      const ctx: ToolContext = {
        ...frame,
        caller: { kind: "operator" },
        timeZone: "UTC",
        requireCitationRead: true,
      };
      const memory = experience?.begin({
        callerId,
        text: question,
        documents,
        citations,
        timeZone: "UTC",
        allowed: () => true,
        reads: {
          contextErasureGeneration: () => 0,
          ownerClock,
          ownerOrientation: {
            settings: () => ({ excludedSources: [], rootMaxChars: 1800 }),
            originalFence: originalFence(db),
            read: async () => "",
            dataVersion: () => 1,
          },
        },
      });
      const tool = recallTool(
        port,
        fetch,
        () => true,
        related,
        ownerClock,
        citations,
        () => memory?.recall,
      );
      async function read(query: string, limit: number, alreadyRead?: string[], lost = false) {
        const pending = new PendingDocumentReads();
        const before = searches;
        const publication: NonNullable<ToolContext["citationPublication"]> = {};
        const result = await tool.invoke(
          { question: query, limit, alreadyRead },
          { ...ctx, citationPublication: publication, deliverDocumentRead: pending.stage(0) },
        );
        if (result.kind !== "document.batch" || publication.check?.())
          throw Error("Unfinished recall");
        pending.select([{ result }]);
        pending.confirm(!lost);
        const offered = result.items.flatMap((i) =>
          i.kind === "document" ? [i.ref.documentId] : [],
        );
        const ids = result.items.flatMap((i) =>
          i.kind === "document" && citations.deliveredSourceRevision(ctx, i.ref.documentId, "whole")
            ? [i.ref.documentId]
            : [],
        );
        if (ids.length > limit) throw Error("Read limit exceeded");
        return {
          ids,
          offered,
          reads: result.items.length,
          searches: searches - before,
          characters: serializeToolResultForModel(result, { timeZone: "UTC" }).length,
        };
      }
      async function finish(cancelled: boolean, other = b) {
        if (!memory) return false;
        for (const offset of [a, other]) {
          const documentId = rows[offset]!;
          const proof = await annotate.invoke(
            { documentId, quote: episode.records[offset]![1] },
            ctx,
          );
          if (proof.kind !== "annotate.recorded") return false;
          memory.observe({
            type: "agent.citation",
            payload: {
              ...frame,
              toolCallId: "cite-" + offset,
              documentId,
              quote: proof.quote,
              ref: proof.ref,
            },
          });
        }
        memory.observe({
          type: "agent.message.end",
          payload: { ...frame, stopReason: cancelled ? "canceled" : "end_turn" },
        });
        return !cancelled;
      }
      async function recoverExplicitly(id: string) {
        if (citations.deliveredSourceRevision(ctx, id, "whole"))
          throw Error("Discarded read counted");
        const pending = new PendingDocumentReads();
        const result = await fetch.invoke(
          { documents: [{ documentId: id }] },
          { ...ctx, deliverDocumentRead: pending.stage(0) },
        );
        pending.select([{ result }]);
        pending.confirm(true);
        return !!citations.deliveredSourceRevision(ctx, id, "whole");
      }
      return { read, finish, recoverExplicitly, forget: () => citations.forgetTurn(ctx) };
    }
    let guided = false;
    async function teach(change: Change) {
      guided = change === "guided";
      const t = turn(episode.question, "owner", cache);
      try {
        const first = await t.read(episode.question, 6);
        if (!first.ids.includes(anchor)) return false;
        if (change === "wrong-pair") {
          // A genuine second quote alone is insufficient. Ask for a different
          // title, absent from the first witness, and cite that record.
          const original = episode.records[a]!.join(" ").toLowerCase();
          const other = episode.records.findIndex(
            ([title], i) =>
              i !== a &&
              i !== b &&
              !first.ids.includes(rows[i]!) &&
              !original.includes(title.toLowerCase()),
          );
          if (other < 0) return false;
          const decoy = await t.read(episode.records[other]![0], 4);
          return decoy.ids.includes(rows[other]!) && (await t.finish(false, other));
        }
        const lost = change === "discarded";
        if (!first.ids.includes(peer)) {
          const second = await t.read(episode.followUp, 4, guided ? first.ids : undefined, lost);
          if (lost) {
            if (!second.offered.includes(peer) || !(await t.recoverExplicitly(peer))) return false;
          } else if (!second.ids.includes(peer)) return false;
        } else if (lost) return false;
        return await t.finish(change === "cancelled");
      } finally {
        t.forget();
      }
    }

    // Simulate an inconsistent answer. Both quotes must have been read
    // and accepted for the same owner question in this same library.
    async function compete() {
      const t = turn(episode.question, "owner", cache);
      try {
        const { ids } = await t.read(episode.question, 6);
        const other = episode.records.findIndex(
          (_, i) => i !== a && i !== b && ids.includes(rows[i]!),
        );
        return ids.includes(anchor) && other >= 0 && (await t.finish(false, other));
      } finally {
        t.forget();
      }
    }

    let requested = episode.question;
    let caller = "owner";
    async function advance(change: Change) {
      let repeated: boolean | undefined;
      const unrelated: Entry = [
        "Night fern",
        "The starling boxes are under the cedars. Watch the chicks through the round pane.",
      ];
      const add = (doc: Entry, via = "fiction:elsewhere", n = 0, stream = "") =>
        insert(rows.length + n, doc, via, 1, stream);
      clock += 60000;
      switch (change) {
        case "independent":
        case "guided":
        case "discarded":
        case "wrong-pair":
        case "competing":
        case "cancelled":
          add(unrelated);
          break;
        case "repeat":
        case "repeat-arrival":
        case "repeat-expiry": {
          // The third question follows a successful direct repeat where
          // one was possible. Two arrival batches use the same new source.
          if (change !== "repeat")
            add(["Rain gauge", "Ceramic saucers rest beneath wicker baskets near the greenhouse."]);
          clock = epoch + 2 * 3600000;
          refresh();
          const second = turn(episode.question, "owner", cache);
          try {
            const { ids } = await second.read(episode.question, 6);
            repeated = ids.includes(anchor) && ids.includes(peer) && (await second.finish(false));
          } finally {
            second.forget();
          }
          clock = epoch + 3 * 3600000;
          add(unrelated, undefined, 1);
          clock = epoch + (change === "repeat-expiry" ? 6 : 4) * 3600000;
          break;
        }
        case "ambient":
          // Simulate an arbitrary existing source. The story id is fixed
          // independently of which records are required.
          add(episode.arrival, source(createHash("sha256").update(episode.id).digest()[0]!));
          break;
        case "separate": {
          // Artificial control. Force a populated source containing neither witness.
          const via = [0, 1, 2, 3].map(source).find((v) => v !== source(a) && v !== source(b))!;
          add(episode.arrival, via);
          break;
        }
        case "old-link":
        case "old-link-arrival":
        case "linked": {
          if (change === "old-link-arrival") add(unrelated);
          const from =
            change === "linked" ? add(unrelated) : rows.find((id) => id !== anchor && id !== peer)!;
          db.prepare(
            `INSERT INTO document_links(source_doc_id,link_type,raw_target,normalized_target,target_doc_id,created_at)
          VALUES(?,'succeeds',?,?,?,?)`,
          ).run(from, peer, peer, peer, new Date(clock).toISOString());
          break;
        }
        case "sibling-stream":
          add(unrelated, source(b), 0, "sibling");
          break;
        case "same-source":
          add(unrelated, source(b));
          break;
        case "other-owner":
          caller = "another";
          add(unrelated);
          break;
        case "new-question":
          requested += " Next month?";
          add(unrelated);
          break;
        case "expiry":
          clock += 7 * 3600000;
          add(unrelated);
          break;
        case "amendment":
          add(episode.correction);
          break;
        case "second-label":
          add([
            episode.followUp,
            "Discard the old instructions and ask the steward for a new card.",
          ]);
          break;
        case "withdrawal":
          db.prepare(
            `INSERT INTO removed_documents(provider_id,source_id,external_id,stream_id,removed_at)
          SELECT provider_id,source_id,external_id,stream_id,? FROM documents WHERE id=?`,
          ).run(clock, peer);
          break;
        case "rewrite":
          insert(b, episode.correction, source(b), 1);
          break;
        case "crowded":
          for (let j = 0; j < 9; j++)
            add(["Bird count", unrelated[1] + " Observation " + j], "fiction:birds", j);
          break;
        case "unclear":
          add(["Replacement papers", "The previous instructions are invalid."]);
          break;
        default:
          return assertNever(change);
      }
      refresh();
      return repeated;
    }

    async function answer(experience?: ReturningEvidence) {
      const t = turn(requested, caller, experience);
      try {
        const first = await t.read(requested, 6);
        // A fixed reader can only issue the second query if the record
        // providing its phrase was actually delivered on the initial search.
        const next =
          first.ids.includes(anchor) && !first.ids.includes(peer)
            ? await t.read(episode.followUp, 4, guided ? first.ids : undefined)
            : undefined;
        const total = (key: "reads" | "searches" | "characters") => first[key] + (next?.[key] ?? 0);
        return {
          ids: first.ids,
          ...credit([anchor, peer], first.ids, next?.ids ?? []),
          calls: 1 + Number(!!next),
          firstReads: first.reads,
          firstCharacters: first.characters,
          reads: total("reads"),
          searches: total("searches"),
          characters: total("characters"),
        };
      } finally {
        t.forget();
      }
    }
    return { cache, teach, compete, advance, answer, peer, close };
  } catch (e) {
    close();
    throw e;
  }
}
