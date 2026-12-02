// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Retiring what a connected app held once it is gone.
 *
 * A connection is gone when its access grant, or the principal behind it, is
 * revoked or expired — the access store says so and tells nobody. Every use of
 * a connection's watches already checks its access at that moment — a firing
 * is refused, an answer is refused — so nothing leaks in between. What this
 * adds is the bookkeeping that makes the state legible: the records read as
 * revoked on every surface, the watches behind them can be removed, and a
 * webhook the connection registered is told it will hear nothing more.
 *
 * A connection whose grant stands but no longer carries Watches and Answer is
 * not gone: an operator editing a level can give them back. Its records and
 * webhooks are left alone here — its firings and deliveries are refused at use
 * — and its watches are held until the access returns.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { recordMcpToolInvocationAudit } from "../access/store-audit.js";
import { recordAnswerEgress } from "../privacy/store-audit.js";
import { audit, cancelOpenSubscriptionDeliveries } from "./store-mutation-helpers.js";
import { connectionGrantLiveSql } from "./connection-owner.js";
import { validateConnectionFiringAnswerAuthority } from "./connection-firing-authority.js";
import type { Db } from "../data/types.js";
import type {
  FinalizeConnectionFiringAnswerEgressMutation,
  FinalizeConnectionFiringAnswerEgressMutationResult,
  RetireConnectionSubscriptionsMutation,
  RetireConnectionSubscriptionsMutationResult,
} from "./store-types.js";

/**
 * The reason stamped on a record revoked because its connection is gone.
 *
 * A machine's revocation, like the anchor module's own, so it is told apart
 * from a person's: the watch behind such a record has nobody left to wake, and
 * it is removed rather than repaired.
 */
export const CONNECTION_REVOKED_REASON = "connection-revoked";

/** The reason an endpoint reads once its connection is gone. */
const ENDPOINT_TERMINATED_REASON = "access revoked";

/**
 * The control envelope a standard MCP webhook receives when it is terminated:
 * the JSON-RPC error a request on the revoked connection would also earn.
 */
const TERMINATED_ENVELOPE = JSON.stringify({
  type: "terminated",
  error: { code: -32024, message: "Forbidden", data: { reason: "Access revoked" } },
});

const STANDING_RECORD_STATUSES = "('pending_approval', 'active', 'paused')";

/**
 * One bounded pass: revoke the standing records, and terminate the event
 * endpoints, of connections that are gone.
 *
 * Driven from the grants rather than from the records: the grants that are
 * gone and still hold something are few, and each one's records and endpoints
 * are read through the owner indexes, so the pass costs what it retires rather
 * than what the tables hold. Bounded twice by `limit` — records and endpoints —
 * because a connection can hold many of each and the writer is one thread. A
 * caller that wants the rest runs it again; whatever a pass leaves behind is
 * already refused at use.
 */
export function retireConnectionSubscriptions(
  db: Db,
  input: RetireConnectionSubscriptionsMutation,
): RetireConnectionSubscriptionsMutationResult {
  return db.transaction(() => {
    const { now } = input;
    const limit = Math.max(1, Math.floor(input.limit));
    const goneGrants = db
      .prepare<[number, number], { id: string }>(
        `SELECT g.id FROM access_grants g
          WHERE NOT ${connectionGrantLiveSql("g.id")}
            AND (EXISTS (SELECT 1 FROM subscriptions s
                          WHERE s.access_grant_id = g.id
                            AND s.status IN ${STANDING_RECORD_STATUSES})
                 OR EXISTS (SELECT 1 FROM mcp_event_subscriptions e
                             WHERE e.access_grant_id = g.id AND e.terminated_at IS NULL))
          ORDER BY g.id
          LIMIT ?`,
      )
      .all(now, limit)
      .map((row) => row.id);

    const recordsOf = db.prepare<[string, number], { id: string; current_revision: number }>(
      `SELECT id, current_revision FROM subscriptions
        WHERE access_grant_id = ? AND status IN ${STANDING_RECORD_STATUSES}
        ORDER BY id
        LIMIT ?`,
    );
    const revokeRecord = db.prepare<[number, number, string, string]>(
      `UPDATE subscriptions
          SET status = 'revoked', updated_at = ?, revoked_at = ?, revoked_reason = ?
        WHERE id = ?`,
    );
    const revokeGrants = db.prepare<[number, string]>(
      `UPDATE subscription_grants SET revoked_at = ?
        WHERE subscription_id = ? AND revoked_at IS NULL`,
    );
    const expireApprovals = db.prepare<[number, string]>(
      `UPDATE subscription_approvals
          SET status = 'expired', resolved_at = ?
        WHERE subscription_id = ? AND status = 'pending'`,
    );
    const endpointsOf = db.prepare<[string, number], { id: string; dialect: string }>(
      `SELECT id, dialect FROM mcp_event_subscriptions
        WHERE access_grant_id = ? AND terminated_at IS NULL
        ORDER BY id
        LIMIT ?`,
    );
    const terminateEndpoint = db.prepare<[number, string, number, string]>(
      `UPDATE mcp_event_subscriptions
          SET terminated_at = ?, terminated_reason = ?, active = 0, updated_at = ?
        WHERE id = ?`,
    );
    const cancelEndpointDeliveries = db.prepare<[number, string, string]>(
      `UPDATE mcp_event_deliveries
          SET status = 'cancelled', settled_at = ?, last_error = ?
        WHERE event_subscription_id = ? AND status IN ('pending', 'claimed')`,
    );
    const queueTerminated = db.prepare<[string, string, string, string, number, number]>(
      `INSERT INTO mcp_event_deliveries
         (id, event_subscription_id, event_sequence, kind, webhook_id, control_json,
          status, attempts, next_attempt_at, created_at)
       VALUES (?, ?, NULL, 'terminated', ?, ?, 'pending', 0, ?, ?)`,
    );

    const revokedSubscriptionIds: string[] = [];
    let terminatedEndpoints = 0;
    for (const grantId of goneGrants) {
      const records =
        revokedSubscriptionIds.length < limit
          ? recordsOf.all(grantId, limit - revokedSubscriptionIds.length)
          : [];
      for (const record of records) {
        revokeRecord.run(now, now, CONNECTION_REVOKED_REASON, record.id);
        revokeGrants.run(now, record.id);
        expireApprovals.run(now, record.id);
        cancelOpenSubscriptionDeliveries(db, record.id, now, "connection lost access");
        audit(db, {
          subscriptionId: record.id,
          revision: record.current_revision,
          eventType: "revoked",
          title: "Watch revoked: its connection no longer has access",
          status: "revoked",
          payload: { reason: CONNECTION_REVOKED_REASON },
          createdAt: now,
        });
        revokedSubscriptionIds.push(record.id);
      }
      const endpoints =
        terminatedEndpoints < limit ? endpointsOf.all(grantId, limit - terminatedEndpoints) : [];
      for (const endpoint of endpoints) {
        terminateEndpoint.run(now, ENDPOINT_TERMINATED_REASON, now, endpoint.id);
        cancelEndpointDeliveries.run(now, ENDPOINT_TERMINATED_REASON, endpoint.id);
        // A ChatGPT endpoint has no control envelope to receive; a standard MCP
        // webhook is told, once, that the subscription is over.
        if (endpoint.dialect === "mcp") {
          queueTerminated.run(
            `mcpdel_${randomUUID()}`,
            endpoint.id,
            `msg_terminated_${randomBytes(12).toString("base64url")}`,
            TERMINATED_ENVELOPE,
            now,
            now,
          );
        }
        terminatedEndpoints += 1;
      }
    }
    return { revokedSubscriptionIds, terminatedEndpoints };
  })();
}

/**
 * The final boundary for a connection's Answer about one of its watch's
 * firings.
 *
 * Everything the answer's release rests on commits in one transaction: the
 * firing's authority checked again at this instant (the connection live and
 * still granted Watches and Answer, the record standing, the firing unblocked,
 * its evidence intact), the task bound to exactly this firing, its workflow and
 * its owner, the MCP invocation's own authority fenced and attributed, and the
 * egress recorded. Access withdrawn while the turn ran therefore keeps the
 * answer in, whichever of those it was.
 */
export function finalizeConnectionFiringAnswerEgress(
  db: Db,
  input: FinalizeConnectionFiringAnswerEgressMutation,
): FinalizeConnectionFiringAnswerEgressMutationResult {
  return db.transaction((): FinalizeConnectionFiringAnswerEgressMutationResult => {
    const validated = validateConnectionFiringAnswerAuthority(
      db,
      input.grantId,
      input.firingId,
      input.recordedAt,
    );
    if (validated.outcome !== "authorized") return { outcome: validated.outcome };
    const authority = validated.authority;
    const task = db
      .prepare<
        [string],
        { owner_id: string; workflow_id: string; subscription_firing_id: string | null }
      >("SELECT owner_id, workflow_id, subscription_firing_id FROM answer_tasks WHERE id = ?")
      .get(input.taskId);
    if (
      !task ||
      task.owner_id !== authority.ownerId ||
      task.workflow_id !== authority.workflowId ||
      task.subscription_firing_id !== input.firingId
    ) {
      return { outcome: "task_scope_mismatch" };
    }
    const egress = recordAnswerEgress(
      db,
      {
        id: input.egressId,
        taskId: input.taskId,
        ownerId: authority.ownerId,
        endpoint: "/mcp",
        subscriptionFiringId: input.firingId,
        now: input.recordedAt,
        ...(input.mcpInvocationAudit ? { mcpInvocationAudit: input.mcpInvocationAudit } : {}),
        ...(input.includeCitations ? { includeCitations: true } : {}),
      },
      recordMcpToolInvocationAudit,
    );
    if (!egress) return { outcome: "task_unreleased" };
    const record = db
      .prepare<[string], { subscription_id: string; revision: number }>(
        "SELECT subscription_id, revision FROM subscription_firings WHERE id = ?",
      )
      .get(input.firingId);
    if (record) {
      audit(db, {
        subscriptionId: record.subscription_id,
        revision: record.revision,
        firingId: input.firingId,
        eventType: "answer_egress_recorded",
        title: "Firing answer returned",
        status: "released",
        payload: { firingId: input.firingId, taskId: input.taskId },
        createdAt: input.recordedAt,
      });
    }
    return { outcome: "recorded", egress };
  })();
}
