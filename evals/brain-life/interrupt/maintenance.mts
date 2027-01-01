// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger, type DecisionCapability } from "@omnesis/core";
import { resolveBrainSettings } from "@omnesis/gateway/src/brain/config.js";
import { pendingMaintenanceClaimIds } from "@omnesis/gateway/src/brain/knowledge/claim-maintenance.js";
import { KnowledgeEngine } from "@omnesis/gateway/src/brain/knowledge/engine.js";
import { KnowledgeService } from "@omnesis/gateway/src/brain/knowledge/service.js";
import { knowledgeHash } from "@omnesis/gateway/src/brain/knowledge/storage-validation.js";
import { directKnowledgeGate } from "@omnesis/gateway/src/brain/knowledge/writer.js";
import {
  createKnowledgeBatch,
  enqueueKnowledgeWork,
  listKnowledgeFrontier,
} from "@omnesis/gateway/src/brain/knowledge/work.js";
import { arrival } from "./store.mjs";
import type Database from "better-sqlite3";

const batch = "batch";
const run = "run";
const log = createLogger("eval:interrupt");
type Db = Database.Database;
export type Source = { id: string; revision: string };

function engineAt(db: Db, now: number) {
  const settings = resolveBrainSettings({ bootstrap: { enabled: false } });
  const deps = {
    db,
    clock: () => now,
    log,
    getSettings: () => settings,
    writeGate: directKnowledgeGate(db),
  };
  const service = new KnowledgeService(deps);
  if (service.tasksEnabled()) throw new Error("Unexpected task scope");
  let asked = 0;
  // Every optional classifier votes to skip. Only the real discovery path
  // can override it and transfer a pending review to the wiki frontier.
  const decision: DecisionCapability = {
    modelId: "scripted",
    dispose() {},
    async decide(request) {
      asked++;
      return {
        model: "scripted",
        answers: Object.fromEntries(
          Object.keys(request.questions).map((key) => [key, { type: "score" as const, score: 0 }]),
        ),
      };
    },
  };
  const engine = new KnowledgeEngine({
    ...deps,
    service,
    decisions: { getDecision: () => decision, log, recordSpend: async () => {} },
  });
  return { engine, asked: () => asked };
}

// Admit just this source. Do not write any hints, targets, wiki work items
// or expected outcomes here. The engine must discover them from scratch.
export async function openReview(db: Db, source: Source, onDiscovery: () => number[]) {
  const work = enqueueKnowledgeWork(
    db,
    {
      id: "work",
      subjectId: source.id,
      subjectKind: "source",
      reason: "change",
      inputRevision: source.revision,
      tier: "immediate",
      dueAt: arrival,
    },
    arrival,
  );
  const nodeId = "source:" + source.id;
  const inputVersions = { [nodeId]: source.revision };
  const inputFingerprint = knowledgeHash(inputVersions);
  createKnowledgeBatch(
    db,
    {
      id: batch,
      runId: run,
      tier: "immediate",
      work: [work],
      frontier: [{ nodeId, inputVersions, inputFingerprint, depth: 0 }],
      regionNodeIds: [nodeId],
    },
    arrival,
  );
  const { engine, asked } = engineAt(db, arrival);
  const first = await engine.next(batch, run, { preflight: true });
  const offered = first.items.find((item) => item.id === nodeId);
  if (first.interrupted || first.heldUntil || first.items.length !== Number(!!offered))
    throw new Error("Unexpected discovery frontier");
  const immediate = onDiscovery();
  if (offered) {
    if (offered.source?.id !== source.id || offered.inputFingerprint !== inputFingerprint)
      throw new Error("Unexpected discovery offer");
    // Stand in for an agent finishing discovery with no suggested targets.
    const result = await engine.completeSource(batch, run, nodeId, inputFingerprint);
    if (result === "reroute") throw new Error("Unstable discovery inputs");
  }
  const review = await readReview(db, source, engine);
  return { offered: !!offered, asked: asked(), immediate, ...review };
}

export async function reopenReview(db: Db, source: Source, now: number) {
  return readReview(db, source, engineAt(db, now).engine);
}

async function readReview(db: Db, source: Source, engine: KnowledgeEngine) {
  const view = await engine.next(batch, run);
  if (view.interrupted || view.heldUntil) throw new Error("Review interrupted");
  const pages = listKnowledgeFrontier(db, batch).filter(
    (item) => item.status === "pending" || item.status === "offered",
  );
  const reserved = db
    .prepare<[string, string], { node_id: string }>(
      "SELECT node_id FROM knowledge_batch_regions WHERE batch_id=? AND node_id<>?",
    )
    .all(batch, "source:" + source.id)
    .map((item) => item.node_id);
  const pending = pages.flatMap((page) =>
    pendingMaintenanceClaimIds(db, page).map((claimId) => ({ nodeId: page.nodeId, claimId })),
  );
  const offered = view.items.flatMap((item) =>
    item.pendingClaimIds.map((claimId) => ({ nodeId: item.id, claimId })),
  );
  const reconciliations = view.items.flatMap((item) =>
    (item.reconciliation ?? [])
      .filter(
        (hint) =>
          hint.sourceId === source.id &&
          item.inputVersions["source:" + source.id] === source.revision,
      )
      .map((hint) => ({ nodeId: item.id, claimId: hint.claimId })),
  );
  return {
    planned: pages.map((page) => page.nodeId),
    reserved,
    shown: view.items.map((item) => item.id),
    pending,
    presented: offered,
    reconciliations,
    reviewBytes: view.items.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify(item)), 0),
  };
}
