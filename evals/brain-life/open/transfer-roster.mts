// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";
import { captureOwnerOrientation } from "@omnesis/gateway/src/brain/knowledge/owner-orientation.js";
import { buildKnowledgeDocumentInput } from "@omnesis/gateway/src/brain/knowledge/mirror.js";
import { knowledgeOwnerReadPredicate } from "@omnesis/gateway/src/brain/knowledge/storage-fence.js";
import {
  getKnowledgeClaims,
  getKnowledgeDependencies,
  getKnowledgeNode,
} from "@omnesis/gateway/src/brain/knowledge/storage-read.js";
import { prepareKnowledgeEvidenceRevision } from "@omnesis/gateway/src/brain/knowledge/storage-source-fence.js";
import { isKnowledgeDocumentReadable } from "@omnesis/gateway/src/brain/knowledge/retrieval-fence.js";
import { readFreshKnowledgeProjection } from "@omnesis/gateway/src/brain/knowledge/projection-read.js";
import {
  KNOWLEDGE_PROVIDER_ID,
  KNOWLEDGE_SOURCE_ID,
} from "@omnesis/gateway/src/brain/knowledge/source-meta.js";
import {
  OPEN_LOOP_PROVIDER_ID,
  OPEN_LOOP_SOURCE_ID,
} from "@omnesis/gateway/src/brain/open-loop-source/source-meta.js";
import { renderOpenLoopBody } from "@omnesis/gateway/src/brain/open-loop-source/document-projection.js";
import { getOpenLoop, listOpenLoopLedger } from "@omnesis/gateway/src/brain/storage/open-loops.js";
import { waitForPeople } from "../reader-ready.mjs";
import {
  highlightMarker,
  inspectHighlights,
  openingAnnotations,
} from "../awareness/arrival-opening.mjs";
import {
  dialogueRoster,
  type DialogueDocuments,
  type OpeningReceipt,
  type Projection,
} from "../dialogue-documents.mjs";
import { hash, type Episode } from "./records.mjs";
import { checkpointFailure } from "./transfer-phase.mjs";
import type { Snapshot } from "./snapshot.mjs";
import type { SyntheticE2EHarness } from "../../../packages/collector/src/e2e/synth-harness.js";

export type Arm = "maintained" | "raw";
type Visible = Episode["upsert"][number] & { created: string; received: string };

/** Compute receipt time separately from creation and update. This has no
 * dependency on questions or judgments. Withdrawals have no visible row. */
export function visibleRecords(episodes: readonly Episode[]) {
  const visible = new Map<string, Visible>();
  for (const episode of episodes) {
    for (const key of episode.remove ?? []) visible.delete(key);
    for (const row of episode.upsert)
      visible.set(row.id, {
        ...row,
        created: visible.get(row.id)?.created ?? row.at,
        received: episode.receivedAt ?? episode.at,
      });
  }
  return visible;
}

type Row = {
  id: string;
  source: string;
  provider: string;
  external: string;
  title: string;
  content: string;
  created: string;
  updated: string;
  kind: string;
  checksum: string;
};
type Mirror = Projection & { title: string };

// A drain or shutdown can run after the writer's last snapshot. Never let
// the first restored reader redefine the baseline for all later readers.
function checkWriterState(
  db: Database.Database,
  step: Snapshot,
  views: ReadonlyMap<string, Mirror>,
) {
  const mirrors = (source: string) =>
    new Map([...views.values()].filter((v) => v.sourceId === source).map((v) => [v.nodeId, v]));
  const knowledge = mirrors(KNOWLEDGE_SOURCE_ID);
  const tasks = mirrors(OPEN_LOOP_SOURCE_ID);
  if (knowledge.size + tasks.size !== views.size) throw checkpointFailure("duplicate-projection");
  const expected = new Map([...step.pages, ...step.otherNodes].map((n) => [n.id, n]));
  const hidden = new Set(step.hidden);
  for (const { id } of db.prepare<[], { id: string }>("SELECT id FROM knowledge_nodes").all()) {
    const node = getKnowledgeNode(db, id);
    if (!node) {
      if (!hidden.delete(id)) throw checkpointFailure("visibility");
      continue;
    }
    const restored = {
      ...node,
      claims: getKnowledgeClaims(db, id),
      dependencies: getKnowledgeDependencies(db, id),
    };
    if (!expected.has(id) || hash(expected.get(id)) !== hash(restored))
      throw checkpointFailure("node");
    expected.delete(id);
    // Owner nodes need not have a knowledge mirror. An active page must
    // have one, including a newly stale body read through the normal fence.
    const page = node.kind === "root" || node.kind === "wiki";
    const mirror = knowledge.get(id);
    if (
      (mirror || (page && node.canonicalFields.withdrawn !== true)) &&
      (!mirror ||
        mirror.title !== node.title ||
        mirror.content !== buildKnowledgeDocumentInput(node).content)
    )
      throw checkpointFailure("page-projection");
  }
  if (expected.size || hidden.size) throw checkpointFailure("missing-node");

  const loops = db
    .prepare<[], { id: string }>(
      `SELECT * FROM open_loops WHERE ${knowledgeOwnerReadPredicate(db, "open_loops.id")}`,
    )
    .all();
  // The writer stores the full rows, with no guaranteed SQL iteration order.
  const fingerprint = (rows: readonly unknown[]) => hash(rows.map(hash).sort());
  if (tasks.size !== loops.length) throw checkpointFailure("loop-count");
  if (fingerprint(loops) !== fingerprint(step.loops)) throw checkpointFailure("loop-state");
  if (
    fingerprint(db.prepare("SELECT * FROM open_loop_docs").all()) !== fingerprint(step.loopEvidence)
  )
    throw checkpointFailure("loop-evidence");
  if (
    fingerprint(db.prepare("SELECT * FROM open_loop_ledger").all()) !==
    fingerprint(step.loopHistory)
  )
    throw checkpointFailure("loop-history");
  for (const { id } of loops) {
    const loop = getOpenLoop(db, id);
    const mirror = tasks.get(id);
    if (!loop || !mirror) throw checkpointFailure("loop-missing");
    if (mirror.title !== loop.title) throw checkpointFailure("loop-title");
    if (mirror.content !== renderOpenLoopBody(loop, listOpenLoopLedger(db, id)))
      throw checkpointFailure("loop-content");
  }
}

// Verify only the system envelope on the first model request. The marks
// in the overview, suggested page links, and ordinary highlight text are
// never full reads. The per-turn fork already checked every version and
// body against the independently reconstructed episode prefix.
export function transferOpening(
  view: {
    overview: string;
    text: string;
    excerpts?: {
      candidates: readonly {
        documentId: string;
        sourceId: string;
        revision: string;
        line: readonly string[];
        scheduled: boolean;
      }[];
    };
  },
  originals: ReadonlyMap<string, { id: string; content: string; sourceId: string }>,
  identity: readonly { id: string; key: string; sourceId: string; version: string }[],
) {
  const reads: { id: string; body: string }[] = [];
  let observed = false;
  let status: OpeningReceipt["status"] | undefined;
  const candidates = view.excerpts?.candidates ?? [];
  const eligible = candidates.length;
  return {
    reads,
    receipt(): OpeningReceipt {
      if (!status) throw Error("Missing transfer opening observation");
      return { status, eligible };
    },
    observe(system: string) {
      if (observed) throw Error("Repeated transfer opening");
      observed = true;
      const records = openingAnnotations(system);
      if (!records.length) {
        const marked = system.includes(highlightMarker);
        if (!view.text) status = marked ? "changed" : "no-context";
        else if (system.includes(view.text) && marked === view.text.includes(highlightMarker))
          status = eligible ? "links-only" : "no-candidate";
        else
          status =
            marked || (!!view.overview && system.includes(view.overview)) ? "changed" : "missing";
        return;
      }
      const library = [...originals].map(([id, row]) => ({
        id,
        key: row.id,
        body: row.content,
        qualified: {},
      }));
      const { opened } = inspectHighlights(system + "\n", view, library, candidates);
      if (opened.length !== records.length) throw Error("Unexpected transfer opening");
      const verified = opened.map((id) => {
        const row = originals.get(id);
        const match = view.excerpts?.candidates.find((c) => c.documentId === id);
        if (
          !match ||
          !row ||
          match.sourceId !== row.sourceId ||
          !identity.some(
            (i) =>
              i.id === id &&
              i.key === row.id &&
              i.sourceId === row.sourceId &&
              i.version === match.revision,
          )
        )
          throw Error("Unverified transfer opening");
        return { id: row.id, body: row.content };
      });
      reads.push(...verified);
      status = "opened";
    },
  };
}

// The writer and both restored readers must see exactly the episode
// prefix. Independent of the answer key and of the writer's own manifest.
export function episodeInventory(db: Database.Database, episodes: readonly Episode[]) {
  const visible = visibleRecords(episodes);
  const byExternal = new Map([...visible.values()].map((row) => [hash(row.id), row]));
  const originals = new Map<string, { id: string; content: string; sourceId: string }>();
  const revisions = prepareKnowledgeEvidenceRevision(db);
  const identity = [];
  const rows = db
    .prepare<[], Row>(
      "SELECT id,source_id source,provider_id provider,external_id external,title,content,source_created_at created,source_updated_at updated,json_extract(metadata,'$.documentType') kind,content_hash checksum FROM documents ORDER BY id",
    )
    .all();
  for (const doc of rows) {
    const { id, source: sourceId, provider, external, content } = doc;
    const original = byExternal.get(external);
    if (original) {
      const channel = original.channel ?? "mail";
      const version = revisions(id);
      if (!version) throw checkpointFailure("version");
      if (
        sourceId !== "synthetic:" + channel ||
        provider !== sourceId ||
        doc.kind !== (channel === "mail" ? "email" : channel)
      )
        throw checkpointFailure("channel");
      if (
        doc.title !== original.title ||
        content !== original.body ||
        Date.parse(doc.created) !== Date.parse(original.created) ||
        Date.parse(doc.updated) !== Date.parse(original.at)
      )
        throw checkpointFailure("original");
      originals.set(id, { id: original.id, content, sourceId });
      identity.push({ id, key: original.id, sourceId, version });
      byExternal.delete(external);
      continue;
    }
    if (
      !(sourceId === KNOWLEDGE_SOURCE_ID && provider === KNOWLEDGE_PROVIDER_ID) &&
      !(sourceId === OPEN_LOOP_SOURCE_ID && provider === OPEN_LOOP_PROVIDER_ID)
    )
      throw checkpointFailure("document");
  }
  if (byExternal.size) throw checkpointFailure("library");
  return { rows, originals, identity };
}

export function readerRoster(
  db: Database.Database,
  episodes: readonly Episode[],
  step: Snapshot,
  arm: Arm,
  question?: string,
) {
  const maintained = new Map(step.documents.filter((d) => !d.removed).map((d) => [d.key, d]));
  const views = new Map<string, Mirror>();
  if (
    arm === "raw" &&
    db
      .prepare(
        `SELECT 1 FROM knowledge_nodes WHERE kind!='root' OR trim(markdown)!='' OR trim(plain_text)!=''
          UNION ALL SELECT 1 FROM open_loops UNION ALL SELECT 1 FROM knowledge_claims
          UNION ALL SELECT 1 FROM cognition_runs WHERE attempts>0 LIMIT 1`,
      )
      .get()
  )
    throw checkpointFailure("synthesis");
  const { rows, originals, identity } = episodeInventory(db, episodes);
  if (maintained.size !== originals.size) throw checkpointFailure("library");
  for (const { id, key, version } of identity) {
    const expected = maintained.get(key);
    if (!expected || (arm === "maintained" && (id !== expected.id || version !== expected.version)))
      throw checkpointFailure("version");
  }
  for (const doc of rows) {
    const { id, source: sourceId, provider, external, content } = doc;
    if (originals.has(id)) continue;
    if (sourceId === KNOWLEDGE_SOURCE_ID && provider === KNOWLEDGE_PROVIDER_ID) {
      const node = db
        .prepare<[string], { kind: string; revision: number }>(
          "SELECT kind,revision FROM knowledge_nodes WHERE id=?",
        )
        .get(external);
      if (!node || (arm === "raw" && node.kind !== "root")) throw checkpointFailure("projection");
      // Direct page fetch can supply a newly stale view before the index
      // mirror catches up. Its read-time fence still owns the decision.
      const body = isKnowledgeDocumentReadable(db, id, sourceId)
        ? content
        : readFreshKnowledgeProjection(db, id, null)?.row.content;
      if (body === undefined) continue;
      views.set(id, { nodeId: external, sourceId, content: body, title: doc.title, ...node });
    } else if (
      arm === "maintained" &&
      sourceId === OPEN_LOOP_SOURCE_ID &&
      provider === OPEN_LOOP_PROVIDER_ID
    ) {
      if (isKnowledgeDocumentReadable(db, id, sourceId))
        views.set(id, { nodeId: external, sourceId, content, title: doc.title, kind: "loop" });
    } else throw checkpointFailure("document");
  }
  if (arm === "maintained") checkWriterState(db, step, views);
  // KnowledgeUpkeep creates a blank root on the first maintenance tick.
  // The parked control usually has no root at all. Never seed one to make
  // that control resemble the maintained library.
  const roots = [...views.values()].filter((v) => v.kind === "root");
  if (roots.length > 1 || (arm === "maintained" && !roots.length)) throw checkpointFailure("root");
  const documents: DialogueDocuments = dialogueRoster(originals, views);
  if (question !== undefined) {
    const view = captureOwnerOrientation(db, {
      now: Date.parse(episodes.at(-1)!.at),
      timeZone: "UTC",
      tasks: true,
      excludedSources: [],
      rootMaxChars: 8000,
      query: question,
      proposeExcerpts: true,
    });
    documents.opening = transferOpening(view, originals, identity);
  }
  return {
    documents,
    inventory: {
      identity,
      projections: views.size,
      fingerprint: hash([rows, identity, [...views]]),
    },
  };
}

// A count alone cannot distinguish a withdrawn original or a previous
// revision from the correct member. Drain against the actual id/hash pairs.
export async function readyIndex(h: SyntheticE2EHarness, db: Database.Database, stop: AbortSignal) {
  const signal = AbortSignal.any([stop, AbortSignal.timeout(90_000)]);
  const index = new Database(h.indexDbPath, { readonly: true, fileMustExist: true });
  try {
    const originals = db.prepare("SELECT id, content_hash FROM documents ORDER BY id");
    const indexed = index.prepare(
      "SELECT document_id id, content_hash FROM indexed_documents ORDER BY document_id",
    );
    for (;;) {
      signal.throwIfAborted();
      const stats = await h.gatewayJson<{ totalIndexErrors?: number; totalDegraded?: number }>(
        "/index/stats",
        { signal },
      );
      if (stats.totalIndexErrors || stats.totalDegraded) throw Error("Transfer index degraded");
      if (hash(originals.all()) === hash(indexed.all())) break;
      await delay(200, undefined, { signal });
    }
    await waitForPeople(db, signal);
    await h.refreshSearchSnapshot(signal);
  } finally {
    index.close();
  }
}
