// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Whether a connected app may ask Answer about one of its watch's firings.
 *
 * Read twice for every such answer: by the service before the turn starts, to
 * decide what the turn may read, and by the writer in the transaction that
 * records the answer leaving, so access withdrawn while the turn ran keeps the
 * answer in. One function for both, so the two checks cannot drift apart.
 */

import { claudeTaskAllowsAsk } from "../mcp/events/watch-hook.js";
import {
  conditionEvidenceKind,
  parseStoredSubscriptionJson,
  storedSubscriptionCompiledPlanCodec,
  subscriptionEvidenceDocumentIdsCodec,
  subscriptionInterpretationCodec,
} from "./store-codecs.js";
import { connectionWatchAuthoritySql } from "./connection-owner.js";
import {
  hostWatchAgentOfColumns,
  sameHostWatchAgent,
  watchKeeperLive,
  type HostWatchAgent,
} from "./host-watch-agent.js";
import { subscriptionOwnerIdForGrant } from "./store-queries.js";
import { isWatchV2Plan } from "./watch-v2-plan.js";
import type { FiringAnswerEvidence } from "../privacy/firing-evidence.js";
import type { Db } from "../data/types.js";

/** What a connection's Answer about one firing may start from. */
export interface ConnectionFiringAnswerAuthority {
  /** The owner the Answer turn is attributed to: the record's own. */
  ownerId: string;
  /** The workflow every Answer about this firing runs in. */
  workflowId: string;
  evidence:
    | {
        kind: "documents";
        documentIds: string[];
        eventKey: string;
        conditionSummary: string;
        firedAt: number;
      }
    | { kind: "observation"; firingEvidence: FiringAnswerEvidence };
  watchId: string;
}

export type ConnectionFiringAnswerAuthorityResult =
  | { outcome: "authorized"; authority: ConnectionFiringAnswerAuthority }
  /** No such firing, or it belongs to another owner. */
  | { outcome: "not_found" }
  /** The firing is this connection's, and it may not be asked about now. */
  | { outcome: "unavailable" };

interface FiringAuthorityRow {
  firing_status: string;
  index_event_key: string;
  revision: number;
  evidence_count: number;
  observation_json: string | null;
  fired_at: number;
  live_evidence_count: number;
  evidence_json: string;
  access_grant_id: string | null;
  host_issuer: string | null;
  host_person: string | null;
  host_agent: string | null;
  owner_id: string;
  subscription_status: string;
  current_revision: number;
  subscription_expires_at: number | null;
  subscription_revoked_at: number | null;
  compiled_plan_json: string;
  interpretation_json: string;
  grant_owner: string | null;
  grant_expires_at: number | null;
  grant_revoked_at: number | null;
  grant_workflow_id: string | null;
  workflow_id: string;
  workflow_owner_id: string;
  workflow_status: string;
  workflow_expires_at: number;
  connection_live: number;
  event_watch_id: string | null;
}

/**
 * Everything a firing's disclosure rests on, checked at `now`: the firing
 * belongs to a record this connection owns and kept for exactly this caller
 * (the same agent host agent, or none), the connection — and that agent —
 * may still own watches, the record is active on the revision that fired,
 * its approval stands, the firing was not blocked, and every document it
 * named still exists. Another agent's firing is `not_found`, exactly as
 * another connection's is, so nothing tells a caller it exists.
 *
 * One other caller may ask: the connection the owner allowed when confirming
 * the watch's Claude scheduled task, asking as itself rather than as an agent
 * host's agent. It may ask about that watch's firings and nothing else, under
 * every other condition above, which are the watch's connection's.
 */
export function validateConnectionFiringAnswerAuthority(
  db: Db,
  caller: { grantId: string; agent: HostWatchAgent | null },
  firingId: string,
  now: number,
): ConnectionFiringAnswerAuthorityResult {
  const { grantId } = caller;
  const row = db
    .prepare<[number, string], FiringAuthorityRow>(
      `SELECT f.status AS firing_status, f.index_event_key, f.revision, f.evidence_count,
              f.observation_json, f.fired_at,
              (SELECT COUNT(*) FROM subscription_firing_evidence e WHERE e.firing_id = f.id)
                AS live_evidence_count,
              COALESCE((SELECT json_group_array(e.document_id)
                          FROM subscription_firing_evidence e WHERE e.firing_id = f.id), '[]')
                AS evidence_json,
              s.access_grant_id, s.host_issuer, s.host_person, s.host_agent,
              s.owner_id, s.status AS subscription_status,
              s.current_revision, s.expires_at AS subscription_expires_at,
              s.revoked_at AS subscription_revoked_at,
              r.compiled_plan_json, r.interpretation_json,
              g.access_grant_id AS grant_owner, g.expires_at AS grant_expires_at,
              g.revoked_at AS grant_revoked_at, g.workflow_id AS grant_workflow_id,
              w.id AS workflow_id, w.owner_id AS workflow_owner_id,
              w.status AS workflow_status, w.expires_at AS workflow_expires_at,
              ${connectionWatchAuthoritySql("s.access_grant_id")} AS connection_live,
              (SELECT ev.watch_id FROM mcp_events ev WHERE ev.firing_id = f.id) AS event_watch_id
         FROM subscription_firings f
         JOIN subscriptions s ON s.id = f.subscription_id
         JOIN subscription_revisions r
           ON r.subscription_id = f.subscription_id AND r.revision = f.revision
         LEFT JOIN subscription_grants g
           ON g.subscription_id = f.subscription_id AND g.revision = f.revision
         JOIN answer_workflows w ON w.id = f.workflow_id
        WHERE f.id = ?`,
    )
    .get(now, firingId);
  if (!row || row.access_grant_id === null) return { outcome: "not_found" };
  const keeperAgent = hostWatchAgentOfColumns(row);
  const keeper = row.access_grant_id === grantId && sameHostWatchAgent(keeperAgent, caller.agent);
  const allowedByTask =
    !keeper &&
    caller.agent === null &&
    row.event_watch_id !== null &&
    claudeTaskAllowsAsk(db, row.event_watch_id, grantId);
  if (!keeper && !allowedByTask) return { outcome: "not_found" };
  const watchGrantId = row.access_grant_id;
  const unavailable = { outcome: "unavailable" } as const;
  if (
    row.connection_live !== 1 ||
    (keeperAgent !== null && !watchKeeperLive(db, watchGrantId, keeperAgent, now)) ||
    row.owner_id !== subscriptionOwnerIdForGrant(watchGrantId) ||
    row.subscription_status !== "active" ||
    row.subscription_revoked_at !== null ||
    (row.subscription_expires_at !== null && row.subscription_expires_at <= now) ||
    row.current_revision !== row.revision ||
    row.firing_status === "blocked" ||
    row.live_evidence_count !== row.evidence_count ||
    row.grant_owner !== watchGrantId ||
    row.grant_revoked_at !== null ||
    row.grant_expires_at === null ||
    row.grant_expires_at <= now ||
    row.grant_workflow_id !== row.workflow_id ||
    row.workflow_status !== "active" ||
    row.workflow_expires_at <= now ||
    row.workflow_owner_id !== row.owner_id
  ) {
    return unavailable;
  }
  const plan = parseStoredSubscriptionJson(
    storedSubscriptionCompiledPlanCodec,
    row.compiled_plan_json,
    "compiled plan",
  );
  if (!isWatchV2Plan(plan)) return unavailable;
  // A condition-only plan whose firing somehow recorded documents disagrees
  // with what was approved; nothing is admitted over it.
  if (plan.predicate.evidence === "condition-only" && row.evidence_count !== 0) {
    return unavailable;
  }
  const evidence: ConnectionFiringAnswerAuthority["evidence"] =
    row.evidence_count === 0
      ? {
          kind: "observation",
          firingEvidence: {
            kind: conditionEvidenceKind(plan),
            conditionSummary: parseStoredSubscriptionJson(
              subscriptionInterpretationCodec,
              row.interpretation_json,
              "interpretation",
            ).summary,
            firedAt: row.fired_at,
            ...observationOf(row.observation_json),
          },
        }
      : {
          kind: "documents",
          eventKey: row.index_event_key,
          conditionSummary: parseStoredSubscriptionJson(
            subscriptionInterpretationCodec,
            row.interpretation_json,
            "interpretation",
          ).summary,
          firedAt: row.fired_at,
          documentIds: [
            ...parseStoredSubscriptionJson(
              subscriptionEvidenceDocumentIdsCodec,
              row.evidence_json,
              "firing evidence",
            ),
          ],
        };
  return {
    outcome: "authorized",
    authority: {
      ownerId: row.owner_id,
      workflowId: row.workflow_id,
      evidence,
      watchId: plan.predicate.watchId,
    },
  };
}

function observationOf(raw: string | null): { observation?: Readonly<Record<string, unknown>> } {
  if (raw === null) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      Object.keys(parsed).length > 0
      ? { observation: parsed as Record<string, unknown> }
      : {};
  } catch {
    return {};
  }
}
