// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type Database from "better-sqlite3";
import type { ExecutedTool } from "./brain-bench/obs.js";

/** The decision view omits discovery calls. Keep the exact recovered
 * discovery entries separate from the ordinals of failed visible actions.
 * A tool's error code alone proves nothing: require the driver's durable batch
 * fence and completion of every original batch work obligation (including source
 * seeds), either already settled or replaced at the same revision. This does not
 * prove every inherited frontier mutation executed; the scorecard's semantic gold
 * assertions check its outcomes. Missing transcripts, pending source retries and
 * unrelated completions remain failures.
 */
export function verifiedMaintenanceHandoffs(
  db: Database.Database,
  decision: {
    runId: string;
    attempt: number;
    actions: ReadonlyArray<{ tool: string; ok: boolean }>;
  },
  steps: readonly ExecutedTool[],
) {
  const verified = { actions: new Set<number>(), discoveries: new Set<ExecutedTool>() };
  const failures = decision.actions.filter((action) => !action.ok);
  const refused = steps.filter((step) => step.result?.kind === "error");
  if (!refused.some((step) => step.result?.code === "maintenance_handoff")) return verified;
  const discoveries = refused.filter(
    (step) =>
      step.tool === "knowledge_discovery_complete" && step.result?.code === "maintenance_handoff",
  );
  const errors = refused.filter((step) => !discoveries.includes(step));
  if (
    errors.length !== failures.length ||
    errors.some((step, i) => step.tool !== failures[i]?.tool)
  )
    return verified;
  const batch = db
    .prepare<[string, number], { id: string }>(
      `
    SELECT b.id FROM knowledge_batches b JOIN cognition_runs r ON r.id=b.run_id
    WHERE r.id=? AND r.attempts=? AND r.status='completed' AND r.kind='synthesis'
      AND json_extract(r.payload_json,'$.focus')='knowledge-maintenance'
      AND json_extract(r.payload_json,'$.batchId')=b.id AND b.status='abandoned'
  `,
    )
    .get(decision.runId, decision.attempt);
  if (!batch) return verified;
  const work = db
    .prepare<
      [string],
      {
        status: string;
        recovered: number;
        source: string | null;
        revision: string;
        outstanding: number;
      }
    >(
      `
    SELECT w.status,w.input_revision AS revision, EXISTS (
      SELECT 1 FROM knowledge_work p WHERE p.subject_kind=w.subject_kind
        AND p.subject_id=w.subject_id AND p.reason=w.reason AND p.input_revision=w.input_revision
        AND p.status IN ('pending','batched')
    ) AS outstanding, CASE WHEN w.subject_kind='source' THEN w.subject_id END AS source, EXISTS (
      SELECT 1 FROM knowledge_work next JOIN knowledge_batches b ON b.id=next.batch_id
        JOIN cognition_runs r ON r.id=b.run_id
      WHERE next.subject_kind=w.subject_kind AND next.subject_id=w.subject_id
        AND next.reason=w.reason AND next.input_revision=w.input_revision
        AND next.id!=w.id AND next.created_at>=w.created_at
        AND (next.created_at>w.created_at OR next.rowid>w.rowid)
        AND next.status='completed' AND b.status='completed' AND r.status='completed'
        AND r.kind='synthesis' AND json_extract(r.payload_json,'$.focus')='knowledge-maintenance'
        AND json_extract(r.payload_json,'$.batchId')=b.id
    ) AS recovered FROM knowledge_work w WHERE w.batch_id=?
  `,
    )
    .all(batch.id);
  if (
    !work.length ||
    work.some(
      (item) =>
        item.outstanding ||
        (item.status !== "completed" && (item.status !== "deferred" || !item.recovered)),
    )
  )
    return verified;
  for (const step of discoveries) {
    const row = work.find((item) => item.source && step.args.id === "source:" + item.source);
    const targets = step.args.targets;
    if (!row?.source || !Array.isArray(targets) || !targets.length) continue;
    const linked = db.prepare<[string, string, string]>(
      "SELECT 1 FROM knowledge_discovery_targets WHERE source_id=? AND source_revision=? AND node_id=?",
    );
    if (targets.every((id) => typeof id === "string" && linked.get(row.source!, row.revision, id)))
      verified.discoveries.add(step);
  }
  for (const [ordinal, step] of errors.entries()) {
    if (step.result?.code === "maintenance_handoff") verified.actions.add(ordinal);
  }
  return verified;
}
