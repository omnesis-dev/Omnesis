// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What a connection's watch says to do when it fires.
 *
 * An agent may save, with a watch it creates, instructions — a run woken by a
 * firing reads them to know what to do — and whether that run should continue
 * the conversation that made the watch or start fresh. They are the agent's
 * own words: the owner reads them when approving the watch, and the privacy
 * policy reads them as it reads the condition and purpose.
 *
 * Changing them asks the owner again. The change waits beside the version
 * already approved, which keeps serving until the owner approves the change
 * (it replaces the current version) or keeps the current one. They leave the
 * gateway only in the answer to `ask_omnesis` about one of the watch's
 * firings, to a caller allowed to ask about it, and never in a firing's
 * payload.
 */

import { randomUUID } from "node:crypto";
import { appendAudit } from "../access/store-helpers.js";
import { ANCHOR_ORDER } from "../watch/anchor-order.js";
import { hostWatchAgentOfColumns, watchKeeperLive } from "./host-watch-agent.js";
import type { Db } from "../data/types.js";
import type { ApprovalDecisionAuthority } from "../privacy/approval-authority.js";

/** The longest instructions a watch keeps. */
export const MAX_WATCH_INSTRUCTIONS_CHARS = 2_000;

/** How a run woken by a firing should start. */
export const WATCH_PREFER_VALUES = ["same_conversation", "fresh_run"] as const;
export type WatchPrefer = (typeof WATCH_PREFER_VALUES)[number];

/** One version of what a watch says to do: either half may be absent. */
export interface WatchInstructionsVersion {
  instructions: string | null;
  prefer: WatchPrefer | null;
}

/** A change the agent asked for, waiting for the owner. */
export interface WatchInstructionsChange extends WatchInstructionsVersion {
  /** Names this change, so a decision applies to the text the owner read. */
  id: string;
  requestedAt: number;
}

/** A watch's instructions: the version that serves, and a change that waits. */
export interface WatchInstructionsState {
  current: WatchInstructionsVersion;
  change: WatchInstructionsChange | null;
}

/** A version that says nothing: no instructions and no preference. */
const NO_WATCH_INSTRUCTIONS: WatchInstructionsVersion = {
  instructions: null,
  prefer: null,
};

interface InstructionsRow {
  access_grant_id: string;
  instructions: string | null;
  prefer: string | null;
  change_id: string | null;
  change_instructions: string | null;
  change_prefer: string | null;
  change_requested_at: number | null;
}

function preferOf(value: string | null): WatchPrefer | null {
  return value === "same_conversation" || value === "fresh_run" ? value : null;
}

function stateOf(row: InstructionsRow): WatchInstructionsState {
  return {
    current: { instructions: row.instructions, prefer: preferOf(row.prefer) },
    change:
      row.change_id === null
        ? null
        : {
            id: row.change_id,
            instructions: row.change_instructions,
            prefer: preferOf(row.change_prefer),
            requestedAt: row.change_requested_at ?? 0,
          },
  };
}

function readRow(db: Db, watchId: string): InstructionsRow | undefined {
  return db
    .prepare<[string], InstructionsRow>(
      `SELECT access_grant_id, instructions, prefer, change_id, change_instructions,
              change_prefer, change_requested_at
         FROM watch_instructions WHERE watch_id = ?`,
    )
    .get(watchId);
}

/** The exact instructions, requester and standing record an external decision covers. */
export interface WatchInstructionsHookSnapshot {
  watchId: string;
  requester: {
    grantId: string;
    grantName: string;
    grantRevision: number;
    grantExpiresAt: number | null;
    principalId: string;
    principalName: string;
  };
  record: {
    id: string;
    revision: number;
    status: string;
    expiresAt: number | null;
    compiledPlanJson: string;
    conditionJson: string;
    reactionJson: string;
    workflowId: string;
    workflowName: string;
    workflowPurpose: string;
    hostIssuer: string | null;
    hostPerson: string | null;
    hostAgent: string | null;
  };
  current: WatchInstructionsVersion;
  proposed: WatchInstructionsChange;
}

/**
 * Resolve through the connection/status index, considering only standing rows.
 * Spent history is never scanned by the writer's compare-and-swap check.
 */
export function readWatchInstructionsHookSnapshot(
  db: Db,
  watchId: string,
  now: number,
): WatchInstructionsHookSnapshot | null {
  const row = readRow(db, watchId);
  if (!row) return null;
  const state = stateOf(row);
  if (!state.change) return null;
  const requester = db
    .prepare<
      [string, number],
      {
        grantId: string;
        grantName: string;
        grantRevision: number;
        grantExpiresAt: number | null;
        principalId: string;
        principalName: string;
      }
    >(
      `SELECT g.id AS grantId, g.name AS grantName, g.revision AS grantRevision,
             g.expires_at AS grantExpiresAt, p.id AS principalId, p.name AS principalName
        FROM access_grants g JOIN access_principals p ON p.id = g.principal_id
       WHERE g.id = ? AND g.revoked_at IS NULL AND p.revoked_at IS NULL
         AND (g.expires_at IS NULL OR g.expires_at > ?)`,
    )
    .get(row.access_grant_id, now);
  if (!requester) return null;
  const record = db
    .prepare<[string, string], WatchInstructionsHookSnapshot["record"]>(
      `SELECT s.id, s.current_revision AS revision, s.status, s.expires_at AS expiresAt,
            r.compiled_plan_json AS compiledPlanJson, r.condition_json AS conditionJson,
            r.reaction_json AS reactionJson, r.workflow_id AS workflowId,
            w.name AS workflowName, w.purpose AS workflowPurpose,
            s.host_issuer AS hostIssuer, s.host_person AS hostPerson, s.host_agent AS hostAgent
       FROM subscriptions s
       JOIN subscription_revisions r ON r.subscription_id = s.id AND r.revision = s.current_revision
       JOIN answer_workflows w ON w.id = r.workflow_id
      WHERE s.access_grant_id = ? AND s.integration_device_id IS NULL
        AND s.status IN ('active', 'paused', 'pending_approval')
        AND json_valid(r.compiled_plan_json)
        AND json_extract(r.compiled_plan_json, '$.predicate.kind') = 'watch-v2'
        AND json_extract(r.compiled_plan_json, '$.predicate.watchId') = ?
      ${ANCHOR_ORDER} LIMIT 1`,
    )
    .get(row.access_grant_id, watchId);
  if (
    !record ||
    (record.status !== "active" && record.status !== "paused") ||
    (record.expiresAt !== null && record.expiresAt <= now)
  )
    return null;
  const agent = hostWatchAgentOfColumns({
    host_issuer: record.hostIssuer,
    host_person: record.hostPerson,
    host_agent: record.hostAgent,
  });
  if (!watchKeeperLive(db, requester.grantId, agent, now)) return null;
  return { watchId, requester, record, current: state.current, proposed: state.change };
}

/** Whether two versions say the same thing. */
function sameWatchInstructions(a: WatchInstructionsVersion, b: WatchInstructionsVersion): boolean {
  return a.instructions === b.instructions && a.prefer === b.prefer;
}

/** A version that says something. */
export function hasWatchInstructions(version: WatchInstructionsVersion): boolean {
  return version.instructions !== null || version.prefer !== null;
}

/** A watch's instructions, or null for a watch that has none. A read. */
export function getWatchInstructions(db: Db, watchId: string): WatchInstructionsState | null {
  const row = readRow(db, watchId);
  return row ? stateOf(row) : null;
}

/** The approved preference a firing's event carries, or null. A read. */
export function watchPreferOf(db: Db, watchId: string): WatchPrefer | null {
  return preferOf(
    db
      .prepare<[string], { prefer: string | null }>(
        "SELECT prefer FROM watch_instructions WHERE watch_id = ?",
      )
      .get(watchId)?.prefer ?? null,
  );
}

function principalOf(db: Db, grantId: string): string | undefined {
  return db
    .prepare<[string], { principal_id: string }>(
      "SELECT principal_id FROM access_grants WHERE id = ?",
    )
    .get(grantId)?.principal_id;
}

function audit(
  db: Db,
  input: {
    eventType: string;
    grantId: string;
    watchId: string;
    actorTokenId?: string | null;
    authority?: ApprovalDecisionAuthority;
    now: number;
  },
): void {
  const principalId = principalOf(db, input.grantId);
  appendAudit(db, {
    eventType: input.eventType,
    ...(principalId ? { principalId } : {}),
    grantId: input.grantId,
    ...(input.actorTokenId === undefined ? {} : { actorTokenId: input.actorTokenId }),
    // The watch only: the instructions are the agent's text, kept on the watch.
    detail: { watchId: input.watchId, ...(input.authority ? { authority: input.authority } : {}) },
    now: input.now,
  });
}

/**
 * Keep the instructions a watch was created with. They are approved with the
 * watch's record, so they are saved as the current version. A watch that
 * already has a row keeps it: a retry of the create saves nothing new.
 * Returns whether it saved them.
 */
export function saveWatchInstructions(
  db: Db,
  input: { grantId: string; watchId: string; version: WatchInstructionsVersion; now: number },
): boolean {
  if (!hasWatchInstructions(input.version)) return false;
  return db.transaction((): boolean => {
    const inserted = db
      .prepare(
        `INSERT INTO watch_instructions
           (watch_id, access_grant_id, instructions, prefer, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(watch_id) DO NOTHING`,
      )
      .run(
        input.watchId,
        input.grantId,
        input.version.instructions,
        input.version.prefer,
        input.now,
        input.now,
      ).changes;
    if (inserted === 0) return false;
    audit(db, {
      eventType: "watch-instructions-saved",
      grantId: input.grantId,
      watchId: input.watchId,
      now: input.now,
    });
    return true;
  })();
}

export type RequestWatchInstructionsChangeResult =
  /** The change waits for the owner; it replaced any change that waited before. */
  | { outcome: "requested"; state: WatchInstructionsState }
  /** It says what the current version says; any change that waited is withdrawn. */
  | { outcome: "unchanged"; state: WatchInstructionsState };

/**
 * Ask the owner to change a watch's instructions. The current version keeps
 * serving until the owner decides.
 */
export function requestWatchInstructionsChange(
  db: Db,
  input: { grantId: string; watchId: string; version: WatchInstructionsVersion; now: number },
): RequestWatchInstructionsChangeResult {
  return db.transaction((): RequestWatchInstructionsChangeResult => {
    const row = readRow(db, input.watchId);
    const current = row ? stateOf(row).current : NO_WATCH_INSTRUCTIONS;
    if (sameWatchInstructions(current, input.version)) {
      if (row?.change_id) {
        db.prepare(
          `UPDATE watch_instructions
              SET change_id = NULL, change_instructions = NULL, change_prefer = NULL,
                  change_requested_at = NULL, updated_at = ?
            WHERE watch_id = ?`,
        ).run(input.now, input.watchId);
        audit(db, {
          eventType: "watch-instructions-change-withdrawn",
          grantId: input.grantId,
          watchId: input.watchId,
          now: input.now,
        });
      }
      return {
        outcome: "unchanged",
        state: stateOf(readRow(db, input.watchId) ?? emptyRow(input)),
      };
    }
    const changeId = `wic_${randomUUID()}`;
    if (row) {
      db.prepare(
        `UPDATE watch_instructions
            SET change_id = ?, change_instructions = ?, change_prefer = ?,
                change_requested_at = ?, updated_at = ?
          WHERE watch_id = ?`,
      ).run(
        changeId,
        input.version.instructions,
        input.version.prefer,
        input.now,
        input.now,
        input.watchId,
      );
    } else {
      db.prepare(
        `INSERT INTO watch_instructions
           (watch_id, access_grant_id, change_id, change_instructions, change_prefer,
            change_requested_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.watchId,
        input.grantId,
        changeId,
        input.version.instructions,
        input.version.prefer,
        input.now,
        input.now,
        input.now,
      );
    }
    audit(db, {
      eventType: "watch-instructions-change-requested",
      grantId: input.grantId,
      watchId: input.watchId,
      now: input.now,
    });
    return { outcome: "requested", state: stateOf(readRow(db, input.watchId)!) };
  })();
}

function emptyRow(input: { grantId: string }): InstructionsRow {
  return {
    access_grant_id: input.grantId,
    instructions: null,
    prefer: null,
    change_id: null,
    change_instructions: null,
    change_prefer: null,
    change_requested_at: null,
  };
}

export type DecideWatchInstructionsChangeResult =
  | { outcome: "approved" | "kept"; state: WatchInstructionsState }
  /** No change waits, or the one that waits is not the one the owner read. */
  | { outcome: "none" };

/**
 * The owner's decision on the change that waits: `approve` makes it the
 * current version, `keep` leaves the current version and drops the change.
 * Applies only to the change named by `changeId`, so a newer change the
 * agent asked for while the owner read the old one is never decided unseen.
 */
export function decideWatchInstructionsChange(
  db: Db,
  input: {
    watchId: string;
    changeId: string;
    decision: "approve" | "keep";
    actorTokenId: string | null;
    /** The exact change the deciding surface showed; refused once it has moved on. */
    hookSnapshot?: WatchInstructionsHookSnapshot;
    /** Where the decision was made, when not in the owner's own Omnesis app. */
    authority?: ApprovalDecisionAuthority;
    now: number;
  },
): DecideWatchInstructionsChangeResult {
  return db.transaction((): DecideWatchInstructionsChangeResult => {
    const row = readRow(db, input.watchId);
    if (!row || row.change_id === null || row.change_id !== input.changeId) {
      return { outcome: "none" };
    }
    if (input.hookSnapshot) {
      const current = readWatchInstructionsHookSnapshot(db, input.watchId, input.now);
      if (!current || JSON.stringify(current) !== JSON.stringify(input.hookSnapshot)) {
        return { outcome: "none" };
      }
    }
    if (input.decision === "approve") {
      db.prepare(
        `UPDATE watch_instructions
            SET instructions = change_instructions, prefer = change_prefer,
                change_id = NULL, change_instructions = NULL, change_prefer = NULL,
                change_requested_at = NULL, updated_at = ?
          WHERE watch_id = ?`,
      ).run(input.now, input.watchId);
    } else {
      db.prepare(
        `UPDATE watch_instructions
            SET change_id = NULL, change_instructions = NULL, change_prefer = NULL,
                change_requested_at = NULL, updated_at = ?
          WHERE watch_id = ?`,
      ).run(input.now, input.watchId);
    }
    audit(db, {
      eventType:
        input.decision === "approve"
          ? "watch-instructions-change-approved"
          : "watch-instructions-change-kept",
      grantId: row.access_grant_id,
      watchId: input.watchId,
      actorTokenId: input.actorTokenId,
      ...(input.authority ? { authority: input.authority } : {}),
      now: input.now,
    });
    return {
      outcome: input.decision === "approve" ? "approved" : "kept",
      state: stateOf(readRow(db, input.watchId)!),
    };
  })();
}

/** Forget a watch's instructions, once the watch is gone. Returns whether it had any. */
export function removeWatchInstructions(db: Db, input: { watchId: string }): boolean {
  return (
    db.prepare("DELETE FROM watch_instructions WHERE watch_id = ?").run(input.watchId).changes > 0
  );
}

/** Every watch that has instructions. Bounded by the watches connections keep. A read. */
export function watchesWithInstructions(db: Db): string[] {
  return db
    .prepare<[], { watch_id: string }>("SELECT watch_id FROM watch_instructions")
    .all()
    .map((row) => row.watch_id);
}
