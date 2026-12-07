// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The owner decided an Answer that was held for approval, told to the app
 * that asked it over the watch it asked about.
 *
 * Only an Answer a connection asked about one of its watch's firings has a
 * channel to go back on: the watch's own event log, which the app's push
 * stream already reads. The event carries identifiers only; the app collects
 * the answer itself with `get_answer_status`, under the same review as any
 * other read. A stream sees it only when its opener asks for it
 * (`includeAnswers`), so a client that does not know the event never gets it.
 */

import { randomUUID } from "node:crypto";
import type { Db } from "../../data/types.js";

export const ANSWER_DECIDED_EVENT = "omnesis.answer.decided";

export type AnswerDecision = "approved" | "denied";

const GRANT_OWNER_PREFIX = "access-grant:";

/**
 * Record the decision on the firing's watch, for the connection that asked.
 * Nothing for an Answer that is not a connection's question about a firing it
 * was sent. Indexed lookups only: the task by id, the firing's event by its
 * unique firing id. Called only through the writer, inside the decision's
 * transaction.
 */
export function recordAnswerDecided(
  db: Db,
  input: { taskId: string; decision: AnswerDecision; now: number },
): void {
  const task = db
    .prepare<[string], { owner_id: string; subscription_firing_id: string | null }>(
      "SELECT owner_id, subscription_firing_id FROM answer_tasks WHERE id = ?",
    )
    .get(input.taskId);
  if (!task?.subscription_firing_id || !task.owner_id.startsWith(GRANT_OWNER_PREFIX)) return;
  const grantId = task.owner_id.slice(GRANT_OWNER_PREFIX.length);
  // The event the firing reached the connection by names its watch, and its
  // record names the keeper. The decision goes on that record, so it reaches
  // the keeper's stream alone and goes when the record does; once the record
  // is gone there is no watch left to tell about, and nothing is recorded.
  const fired = db
    .prepare<
      [string, string],
      {
        watch_id: string;
        subscription_id: string;
        host_issuer: string | null;
        host_person: string | null;
        host_agent: string | null;
      }
    >(
      `SELECT e.watch_id, s.id AS subscription_id, s.host_issuer, s.host_person, s.host_agent
         FROM mcp_events e
         JOIN subscriptions s ON s.id = e.subscription_id
        WHERE e.firing_id = ? AND e.access_grant_id = ?`,
    )
    .get(task.subscription_firing_id, grantId);
  if (!fired) return;
  db.prepare(
    `INSERT INTO mcp_events
      (access_grant_id, event_name, event_id, subscription_id, firing_id, watch_id, data_json, occurred_at, created_at, host_issuer, host_person, host_agent)
      VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    grantId,
    ANSWER_DECIDED_EVENT,
    `evt_${randomUUID()}`,
    fired.subscription_id,
    fired.watch_id,
    JSON.stringify({
      taskId: input.taskId,
      firingId: task.subscription_firing_id,
      watchId: fired.watch_id,
      decision: input.decision,
    }),
    input.now,
    input.now,
    fired.host_issuer,
    fired.host_person,
    fired.host_agent,
  );
}
