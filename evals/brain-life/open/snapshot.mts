// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { setTimeout as delay } from "node:timers/promises";
import {
  getKnowledgeClaims,
  getKnowledgeDependencies,
  getKnowledgeNode,
} from "@omnesis/gateway/src/brain/knowledge/storage-read.js";
import { knowledgeOwnerReadPredicate } from "@omnesis/gateway/src/brain/knowledge/storage-fence.js";
import { getKnowledgeEvidence } from "@omnesis/gateway/src/brain/knowledge/storage-evidence.js";
import { prepareKnowledgeEvidenceRevision } from "@omnesis/gateway/src/brain/knowledge/storage-source-fence.js";
import { readMaintenanceProgress } from "../../../packages/collector/src/e2e/brain-bench/maintenance-progress.js";
import { hash } from "./records.mjs";
import type { BrainBench } from "../../../packages/collector/src/e2e/brain-bench/bench.js";

export type Original = { id: string; created: string; removed: boolean; documentHash: string };
type Run = {
  id: string;
  kind: string;
  status: string;
  attempts: number;
  failure_code: string | null;
  usage_json: string | null;
};

// A newly eligible grouping can be invisible to the queue until planning
// has run. One completion could already be in flight when the clock moved.
// Observe two distinct scheduler completions after taking an initial sample.
export async function observePlanning(bench: BrainBench, stop: AbortSignal) {
  const signal = AbortSignal.any([stop, AbortSignal.timeout(60_000)]);
  let previous: number | undefined;
  let advances = 0;
  while (advances < 2) {
    signal.throwIfAborted();
    const { jobs } = await bench.harness.gatewayJson<{
      jobs: { id: string; observation: { lastTickAt?: number } }[];
    }>("/admin/background-jobs", { signal });
    const job = jobs.find(({ id }) => id === "knowledge.maintenance");
    if (!job) throw Error("Missing maintenance scheduler");
    const tick = job.observation.lastTickAt ?? 0;
    if (previous !== undefined && tick > previous) advances++;
    previous = tick;
    if (advances < 2) await delay(125, undefined, { signal });
  }
}

// Like BrainBench.drainUntilQuiet, include producer buffers and confirm after
// another idle tick. At frozen time a failed run parked in backoff still owns
// a running batch. Capture that condition immediately and never advance into it.
export async function settle(bench: BrainBench, now: number, signal: AbortSignal) {
  let confirmed = false;
  for (;;) {
    signal.throwIfAborted();
    const pulse = await bench.obs.pulse();
    const idle =
      !pulse.counts.queuedRuns && !pulse.counts.bufferedWakes && !pulse.runningRuns.length;
    const parked =
      idle &&
      !!bench.sql
        .prepare(
          "SELECT 1 FROM cognition_runs WHERE status='pending' AND last_error IS NOT NULL AND next_attempt_at>? LIMIT 1",
        )
        .get(now);
    const quiet = idle && (parked || readMaintenanceProgress(bench.sql, now).pending === 0);
    if (confirmed && quiet) return parked;
    confirmed = quiet;
    await delay(quiet ? 600 : 250, undefined, { signal });
  }
}

export async function snapshot(
  bench: BrainBench,
  at: string,
  originals: Map<string, Original>,
  settled: Set<string>,
) {
  const db = bench.sql;
  const states = db.transaction(() => {
    const evidenceRevision = prepareKnowledgeEvidenceRevision(db);
    const documents = [...originals].map(([key, r]) => {
      const version = evidenceRevision(r.id);
      const doc = db
        .prepare<[string], { title: string; content: string; created: string; updated: string }>(
          "SELECT title,content,source_created_at AS created,source_updated_at AS updated FROM documents WHERE id=?",
        )
        .get(r.id);
      if (
        r.removed
          ? doc || version
          : !doc ||
            hash([doc.title, doc.content, Date.parse(doc.created), Date.parse(doc.updated)]) !==
              r.documentHash ||
            !version
      )
        throw Error("Original inventory mismatch");
      return { key, id: r.id, version, removed: r.removed };
    });
    const rows = (sql: string) => db.prepare<[], Record<string, unknown>>(sql).all();
    const hidden: string[] = [];
    const nodes = db
      .prepare<[], { id: string }>("SELECT id FROM knowledge_nodes ORDER BY id")
      .all()
      .flatMap(({ id }) => {
        const node = getKnowledgeNode(db, id);
        if (!node) {
          hidden.push(id);
          return [];
        }
        // Use application read fences for both page validity and each claim.
        // A retained source ID alone does not prove the cited generation is current.
        return [
          {
            ...node,
            claims: getKnowledgeClaims(db, id),
            dependencies: getKnowledgeDependencies(db, id),
          },
        ];
      });
    const queue = db
      .prepare<[], Run>(
        "SELECT id,kind,status,attempts,failure_code,usage_json FROM cognition_runs ORDER BY rowid",
      )
      .all();
    return {
      at,
      documents,
      excerpts: db
        .prepare<[], { id: string }>("SELECT id FROM knowledge_evidence ORDER BY id")
        .all()
        .flatMap(({ id }) => {
          const entry = getKnowledgeEvidence(db, id);
          return entry ? [entry] : [];
        }),
      queue,
      hidden,
      pages: nodes.filter((n) => n.kind === "wiki"),
      otherNodes: nodes.filter((n) => n.kind !== "wiki"),
      loops: rows(
        `SELECT * FROM open_loops WHERE ${knowledgeOwnerReadPredicate(db, "open_loops.id")}`,
      ),
      loopEvidence: rows("SELECT * FROM open_loop_docs"),
      loopHistory: rows("SELECT * FROM open_loop_ledger"),
      observations: rows("SELECT * FROM observations"),
      observationEvidence: rows("SELECT * FROM observation_citations"),
      briefs: rows("SELECT * FROM morning_briefs"),
      briefItems: rows("SELECT * FROM morning_brief_items"),
      decisions: rows("SELECT * FROM knowledge_decisions"),
      work: rows("SELECT * FROM knowledge_work"),
      coverage: rows("SELECT * FROM knowledge_discovery_coverage"),
      batches: rows("SELECT * FROM knowledge_batches"),
      frontier: rows("SELECT * FROM knowledge_frontier"),
      cohorts: rows("SELECT * FROM knowledge_organization_cohorts"),
      members: rows("SELECT * FROM knowledge_organization_members"),
      targets: rows("SELECT * FROM knowledge_organization_targets"),
      candidates: rows("SELECT * FROM knowledge_candidates"),
    };
  })();
  const runs = [];
  for (const row of states.queue) {
    if (!row.attempts || settled.has(row.id)) continue;

    runs.push({ ...row, tools: await bench.obs.executedTools(row.id) });
    settled.add(row.id);
  }
  return { ...states, runs };
}
export type Snapshot = Awaited<ReturnType<typeof snapshot>>;
