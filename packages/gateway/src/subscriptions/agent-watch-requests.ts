// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Agents' watch requests that have not become a watch, for the Watches page.
 *
 * A request becomes visible as a watch only once it compiles: then it is an
 * approval waiting for the owner, or a watch already running. Before that it
 * existed nowhere the owner could look. Two kinds of request are in that gap:
 *
 * - **compiling**: a connection's request whose compile is still running or
 *   waits for a compile slot, held in memory by the connection-watch service;
 *   a connection may have several, and each is listed, and
 * - **not compiled**: a compile an agent asked for that ended without a watch
 *   (a refusal, a timeout, or no valid watch), read from the compile's run in
 *   the cognition ledger, which also holds its transcript.
 *
 * Both name the agent the way the Answer audit does.
 */

import { refusalSentence, type RefusalCode } from "@omnesis/watch";
import { parseCognitionSubscriptionCompileRunPayload } from "../brain/run-payloads.js";
import {
  fallbackExternalAgentIdentity,
  privacyExternalAgentIdentities,
} from "../privacy/presentation.js";
import { subscriptionOwnerIdForGrant } from "./store-queries.js";
import type { PrivacyExternalAgentIdentity } from "@omnesis/types/privacy";
import type { Db } from "../data/types.js";
import type { CompilingWatchRequest } from "./connection-watches.js";

/** How long a request that did not compile stays on the Watches page. */
export const NOT_COMPILED_VISIBLE_MS = 24 * 60 * 60 * 1000;
const NOT_COMPILED_LIMIT = 20;

type Requester = { kind: "connection"; grantId: string } | { kind: "device"; deviceId: string };

export interface AgentWatchRequest {
  /** The compile run's id, or the client's request id while still compiling. */
  id: string;
  /** While compiling: the id the watch will keep, whose page shows the compile live. */
  watchId?: string;
  status: "compiling" | "refused" | "failed";
  condition: string;
  label: string | null;
  externalAgent: PrivacyExternalAgentIdentity;
  startedAt: number;
  finishedAt: number | null;
  /** The compile run, whose transcript shows what the compiler did. Null while compiling. */
  compileRunId: string | null;
  /** The compiler's reason, on the admin surface only. */
  reasons?: string[];
  /** Fixed sentences for older compiles without explanations. */
  refusals: Array<{ code: string; sentence: string }>;
  /**
   * While compiling but waiting for a compile slot: how many other requests
   * wait ahead of it. Absent once its compile runs.
   */
  queuedAhead?: number;
}

interface CompileRunRow {
  id: string;
  status: string;
  failure_code: string | null;
  payload_json: string;
  enqueued_at: number;
  completed_at: number | null;
}

export function listAgentWatchRequests(
  db: Db,
  compiling: readonly CompilingWatchRequest[],
  now: number,
): AgentWatchRequest[] {
  const rows = db
    .prepare<[number, number], CompileRunRow>(
      `SELECT id, status, failure_code, payload_json, enqueued_at, completed_at
         FROM cognition_runs
        WHERE kind = 'subscription_compile' AND status IN ('failed', 'completed') AND enqueued_at >= ?
          AND json_extract(payload_json, '$.requester') IS NOT NULL
        ORDER BY enqueued_at DESC, id DESC
        LIMIT ?`,
    )
    .all(now - NOT_COMPILED_VISIBLE_MS, NOT_COMPILED_LIMIT);

  const notCompiled = rows.flatMap((row) => {
    let raw: unknown;
    try {
      raw = JSON.parse(row.payload_json);
    } catch {
      return [];
    }
    const payload = parseCognitionSubscriptionCompileRunPayload(raw);
    if (!payload?.requester) return [];
    if (payload.compileOnly) return [];
    return [{ row, payload, requester: payload.requester }];
  });

  const ownerOf = (requester: Requester) =>
    requester.kind === "connection"
      ? subscriptionOwnerIdForGrant(requester.grantId)
      : `device:${requester.deviceId}`;
  const identities = privacyExternalAgentIdentities(db, [
    ...compiling.map((entry) => subscriptionOwnerIdForGrant(entry.grantId)),
    ...notCompiled.map(({ requester }) => ownerOf(requester)),
  ]);
  const identity = (ownerId: string) => identities.get(ownerId) ?? fallbackExternalAgentIdentity();

  const requestKey = (requester: Requester, condition: string, conversationKey?: string) =>
    conversationKey
      ? `${ownerOf(requester)}:conversation:${conversationKey}`
      : `${ownerOf(requester)}:request:${condition.trim()}`;
  const seen = new Set(
    compiling.map((entry) =>
      requestKey(
        { kind: "connection", grantId: entry.grantId },
        entry.condition,
        entry.conversationKey,
      ),
    ),
  );
  const latest = notCompiled.filter(({ row, payload, requester }) => {
    const key = requestKey(requester, payload.request, payload.conversationKey);
    if (seen.has(key)) return false;
    seen.add(key);
    // A compile stopped because its watch was deleted is not a failure the owner should see.
    return row.status === "failed" && row.failure_code !== "withdrawn";
  });
  return [
    ...compiling.map((entry): AgentWatchRequest => ({
      id: entry.requestId,
      watchId: entry.watchId,
      status: "compiling",
      condition: entry.condition,
      label: entry.label,
      externalAgent: identity(subscriptionOwnerIdForGrant(entry.grantId)),
      startedAt: entry.startedAt,
      finishedAt: null,
      compileRunId: null,
      refusals: [],
      ...(entry.queuedAhead === undefined ? {} : { queuedAhead: entry.queuedAhead }),
    })),
    ...latest.map(({ row, payload, requester }): AgentWatchRequest => ({
      id: row.id,
      status: row.failure_code === "refused" ? "refused" : "failed",
      condition: payload.request,
      label: null,
      externalAgent: identity(ownerOf(requester)),
      startedAt: row.enqueued_at,
      finishedAt: row.completed_at,
      compileRunId: row.id,
      reasons: payload.refusalReasons,
      refusals: (payload.refusalCodes ?? []).map((code) => ({
        code,
        sentence: refusalSentence(code as RefusalCode),
      })),
    })),
  ];
}
