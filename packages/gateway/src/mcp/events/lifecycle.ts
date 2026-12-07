// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import {
  hostWatchAgentColumns,
  hostWatchAgentSql,
  type HostWatchAgent,
} from "../../subscriptions/host-watch-agent.js";
import type { Db } from "../../data/types.js";

export const WATCH_LIFECYCLE_EVENT = "omnesis.watch.lifecycle";
export type WatchLifecycleState =
  | "compiling"
  | "compiled"
  | "refused"
  | "awaiting_approval"
  | "approved"
  | "denied"
  | "paused"
  | "ended";
export type WatchLifecycleInstructions = "pending" | "approved" | "kept";
export interface WatchLifecycleInput {
  grantId: string;
  agent: HostWatchAgent | null;
  watchId: string;
  state: WatchLifecycleState;
  label: string | null;
  /** Fixed, request-only reasons; never a compiler's corpus-derived prose. */
  reason?: string;
  approvalId?: string;
  refusalAnswerTaskId?: string;
  /**
   * Where the watch's instructions stand: a change the agent asked for waits
   * for the owner, or the owner's latest decision on one.
   */
  instructions?: WatchLifecycleInstructions;
  /** Stored separately for owner review; never included in an event's public data. */
  firingEstimate?: {
    perDay: number | null;
    basis: "firings" | "nominations";
    samples: readonly { seq: number }[];
    unavailableRevisions?: number;
    /** The rate had every unreadable revision matched; absent when unbounded. */
    ceilingPerDay?: number;
    shortWindowDays?: number;
  };
  now: number;
}

/** Only request and lifecycle metadata may cross a connection's event transport. */
export function watchLifecycleEventData(input: unknown): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (typeof input !== "object" || input === null || Array.isArray(input)) return result;
  const data = input as Record<string, unknown>;
  for (const key of [
    "watchId",
    "state",
    "label",
    "reason",
    "approvalId",
    "refusalAnswerTaskId",
    "instructions",
  ]) {
    if (!Object.hasOwn(data, key)) continue;
    const value = data[key];
    if (typeof value === "string" || (key === "label" && value === null)) result[key] = value;
  }
  return result;
}

/** Append a transition once. Called only through the writer. */
export function recordWatchLifecycle(db: Db, input: WatchLifecycleInput): void {
  if (input.firingEstimate)
    db.prepare(
      "INSERT INTO watch_compile_estimates (watch_id, access_grant_id, estimate_json, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(watch_id) DO UPDATE SET estimate_json = excluded.estimate_json",
    ).run(input.watchId, input.grantId, JSON.stringify(input.firingEstimate), input.now);
  const prior = db
    .prepare<[string, string, string], { data_json: string }>(
      "SELECT data_json FROM mcp_events WHERE access_grant_id = ? AND watch_id = ? AND event_name = ? ORDER BY sequence DESC LIMIT 1",
    )
    .get(input.grantId, input.watchId, WATCH_LIFECYCLE_EVENT);
  // A transition written without a label (a watch the owner removed, read
  // back only by id) carries the label of the watch's previous one, so every
  // notice names the watch the way its agent knows it.
  const label = input.label?.trim() ? input.label : priorLabel(prior?.data_json);
  const data = JSON.stringify(watchLifecycleEventData({ ...input, label }));
  if (prior?.data_json === data) return;
  db.prepare(
    `INSERT INTO mcp_events
    (access_grant_id, event_name, event_id, subscription_id, firing_id, watch_id, data_json, occurred_at, created_at, host_issuer, host_person, host_agent)
    VALUES (?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.grantId,
    WATCH_LIFECYCLE_EVENT,
    `evt_${randomUUID()}`,
    input.watchId,
    data,
    input.now,
    input.now,
    ...hostWatchAgentColumns(input.agent),
  );
}

function priorLabel(dataJson: string | undefined): string | null {
  if (dataJson === undefined) return null;
  try {
    const label = watchLifecycleEventData(JSON.parse(dataJson))["label"];
    return typeof label === "string" && label.trim() ? label : null;
  } catch {
    return null;
  }
}

/** A receipt proves only lifecycle ownership, never authority to read evidence. */
export function ownsWatchLifecycle(
  db: Db,
  keeper: { grantId: string; agent: HostWatchAgent | null },
  watchId: string,
  now: number,
): boolean {
  return (
    db
      .prepare<Array<string | number | null>, { present: number }>(
        `SELECT 1 AS present FROM mcp_events e WHERE e.access_grant_id = ? AND e.watch_id = ?
      AND e.event_name = ? AND e.created_at > ? AND ${hostWatchAgentSql("e")} LIMIT 1`,
      )
      .get(
        keeper.grantId,
        watchId,
        WATCH_LIFECYCLE_EVENT,
        now - 30 * 24 * 60 * 60_000,
        ...hostWatchAgentColumns(keeper.agent),
      ) !== undefined
  );
}

/** A keeper's watch as its lifecycle receipts tell it: where it stands now, and since when it exists. */
export interface KeptWatchLifecycle {
  state: WatchLifecycleState;
  /** The fixed sentence of the latest receipt, when it carries one. */
  reason?: string;
  refusalAnswerTaskId?: string;
  /** The label of the latest receipt: the watch's label, or its condition when it had none. */
  label: string | null;
  /** When the first receipt was recorded, in milliseconds. */
  firstAt: number;
}

/**
 * The latest lifecycle receipt of one of a keeper's watches, or null for a
 * watch it keeps no receipt of. This is what remains of a create request
 * whose compile ended without a watch, refused or cut short by a restart.
 */
export function keptWatchLifecycle(
  db: Db,
  keeper: { grantId: string; agent: HostWatchAgent | null },
  watchId: string,
): KeptWatchLifecycle | null {
  const rows = db
    .prepare<Array<string | null>, { data_json: string; occurred_at: number }>(
      `SELECT data_json, occurred_at FROM mcp_events e
        WHERE e.access_grant_id = ? AND e.watch_id = ? AND e.event_name = ?
          AND ${hostWatchAgentSql("e")}
        ORDER BY e.sequence`,
    )
    .all(keeper.grantId, watchId, WATCH_LIFECYCLE_EVENT, ...hostWatchAgentColumns(keeper.agent));
  const first = rows[0];
  const last = rows.at(-1);
  if (!first || !last) return null;
  const data = watchLifecycleEventData(JSON.parse(last.data_json));
  const state = data["state"];
  if (typeof state !== "string") return null;
  return {
    state: state as WatchLifecycleState,
    ...(typeof data["reason"] === "string" ? { reason: data["reason"] } : {}),
    ...(typeof data["refusalAnswerTaskId"] === "string"
      ? { refusalAnswerTaskId: data["refusalAnswerTaskId"] }
      : {}),
    label: typeof data["label"] === "string" ? data["label"] : null,
    firstAt: first.occurred_at,
  };
}

/** The label of a watch's latest lifecycle receipt: its label, or its condition. A read. */
export function latestWatchLabel(db: Db, watchId: string): string | null {
  const row = db
    .prepare<[string, string], { data_json: string }>(
      "SELECT data_json FROM mcp_events WHERE watch_id = ? AND event_name = ? ORDER BY created_at DESC, sequence DESC LIMIT 1",
    )
    .get(watchId, WATCH_LIFECYCLE_EVENT);
  if (!row) return null;
  const label = (JSON.parse(row.data_json) as { label?: unknown }).label;
  return typeof label === "string" ? label : null;
}

export function watchFiringEstimate(
  db: Db,
  watchId: string,
): WatchLifecycleInput["firingEstimate"] | null {
  const row = db
    .prepare<[string], { estimate_json: string }>(
      "SELECT estimate_json FROM watch_compile_estimates WHERE watch_id = ?",
    )
    .get(watchId);
  return row
    ? (JSON.parse(row.estimate_json) as NonNullable<WatchLifecycleInput["firingEstimate"]>)
    : null;
}

export function removeWatchCompileEstimate(db: Db, input: { watchId: string }): void {
  db.prepare("DELETE FROM watch_compile_estimates WHERE watch_id = ?").run(input.watchId);
}

export function watchCompileEstimateIds(db: Db): string[] {
  return db
    .prepare<[], { watch_id: string }>("SELECT watch_id FROM watch_compile_estimates")
    .all()
    .map((row) => row.watch_id);
}
