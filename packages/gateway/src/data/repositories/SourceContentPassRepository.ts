// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isResyncContent } from "@omnesis/types";
import { sourceContentPassCursorCodec } from "../json-columns.js";
import type {
  ContentPassState,
  ContentPassStatus,
  PendingContentPass,
  ResyncContent,
} from "@omnesis/types";
import type { Db } from "../types.js";

/**
 * Content passes: re-reads of one source limited to its pictures or its PDFs.
 *
 * A pass is a record beside the source's sync state, with a position of its
 * own. Asking for one moves no cursor, so the source's ordinary syncs go on as
 * they were, and a collector that is offline finds the pass when it next reads
 * the sync state. Its pages are fenced like any page: on the write epoch of
 * the sync that runs it, and on `requested_at`, so a page of a pass that was
 * stopped, or asked for again since, changes nothing.
 *
 * A pass whose source cannot read the content alone is carried out by an
 * in-place resync of the whole source; it is `whole`, and is done when that
 * read ends.
 */

interface PassRow {
  source_id: string;
  device_id: string;
  content: string;
  state: ContentPassState;
  cursor: string | null;
  cursor_device_id: string | null;
  whole: number;
  requested_at: string | null;
  seen: number;
  added: number;
  failed: number;
  gone: number;
  reason: string | null;
}

export interface StoredContentPass extends Omit<ContentPassStatus, "whole"> {
  sourceId: string;
  streamId: string;
  whole: boolean;
}

function toPass(row: PassRow): StoredContentPass | null {
  if (!isResyncContent(row.content)) return null;
  return {
    sourceId: row.source_id,
    streamId: row.device_id,
    content: row.content,
    state: row.state,
    whole: row.whole === 1,
    ...(row.requested_at === null ? {} : { requestedAt: row.requested_at }),
    seen: row.seen,
    added: row.added,
    failed: row.failed,
    ...(row.gone > 0 ? { gone: row.gone } : {}),
    ...(row.reason === null ? {} : { reason: row.reason }),
  };
}

export function listContentPasses(db: Db, sourceId?: string): StoredContentPass[] {
  const rows = (
    sourceId === undefined
      ? db
          .prepare("SELECT * FROM source_content_passes ORDER BY source_id, device_id, content")
          .all()
      : db
          .prepare(
            "SELECT * FROM source_content_passes WHERE source_id = ? ORDER BY device_id, content",
          )
          .all(sourceId)
  ) as PassRow[];
  return rows.flatMap((row) => toPass(row) ?? []);
}

/**
 * The passes a collector has to run on a stream. On a source whose members
 * each read a replica of their own, a position belongs to the member that
 * reached it: another one starts over, and what is already stored costs it a
 * look and nothing more.
 */
export function pendingContentPasses(
  db: Db,
  sourceId: string,
  streamId: string,
  replicaDeviceId: string | null,
): PendingContentPass[] {
  const rows = db
    .prepare<[string, string], PassRow>(
      `SELECT * FROM source_content_passes
        WHERE source_id = ? AND device_id = ? AND whole = 0 AND state IN ('waiting', 'running')
        ORDER BY requested_at, content`,
    )
    .all(sourceId, streamId);
  return rows.flatMap((row) => {
    if (!isResyncContent(row.content) || row.requested_at === null) return [];
    const usable =
      row.cursor !== null && (replicaDeviceId === null || row.cursor_device_id === replicaDeviceId);
    return [
      {
        content: row.content,
        requestedAt: row.requested_at,
        cursor: usable
          ? sourceContentPassCursorCodec.parseWithFallback(row.cursor!, { rowId: sourceId })
          : null,
      },
    ];
  });
}

/** Whether a page of the pass asked for at `requestedAt` may still be stored. */
export function contentPassIsLive(
  db: Db,
  sourceId: string,
  streamId: string,
  content: ResyncContent,
  requestedAt: string,
): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM source_content_passes
          WHERE source_id = ? AND device_id = ? AND content = ? AND requested_at = ?
            AND whole = 0 AND state IN ('waiting', 'running')`,
      )
      .get(sourceId, streamId, content, requestedAt) !== undefined
  );
}

/**
 * Ask for a pass on each of `streamIds`. One that is already waiting or
 * running keeps its place; any other starts from the beginning.
 */
export function requestContentPass(
  db: Db,
  sourceId: string,
  streamIds: readonly string[],
  content: ResyncContent,
): void {
  const now = new Date().toISOString();
  const request = db.prepare(
    `INSERT INTO source_content_passes
       (source_id, device_id, content, state, requested_at, updated_at)
     VALUES (?, ?, ?, 'waiting', ?, ?)
     ON CONFLICT(source_id, device_id, content) DO UPDATE SET
       state = 'waiting', cursor = NULL, cursor_device_id = NULL, whole = 0,
       requested_at = excluded.requested_at, updated_at = excluded.updated_at,
       seen = 0, added = 0, failed = 0, gone = 0, reason = NULL
     WHERE source_content_passes.state NOT IN ('waiting', 'running')
        OR source_content_passes.whole = 1`,
  );
  db.transaction(() => {
    for (const streamId of streamIds) request.run(sourceId, streamId, content, now, now);
  })();
}

/**
 * Offer a pass on sources that hold documents, one stream each time. One that
 * is waiting or running may have passed over files that now lack what it
 * brings, so it is offered from the start too. One carried by a re-read of the
 * whole source goes on, since that read cannot be stopped.
 */
export function offerContentPass(
  db: Db,
  streams: readonly { sourceId: string; streamId: string }[],
  content: ResyncContent,
): void {
  const now = new Date().toISOString();
  const offer = db.prepare(
    `INSERT INTO source_content_passes (source_id, device_id, content, state, updated_at)
     SELECT $source, $stream, $content, 'offered', $now
      WHERE EXISTS (SELECT 1 FROM documents WHERE source_id = $source)
     ON CONFLICT(source_id, device_id, content) DO UPDATE SET
       state = 'offered', cursor = NULL, cursor_device_id = NULL, whole = 0,
       requested_at = NULL, updated_at = excluded.updated_at,
       seen = 0, added = 0, failed = 0, gone = 0, reason = NULL
     WHERE source_content_passes.state != 'waiting'
        OR source_content_passes.whole = 0`,
  );
  db.transaction(() => {
    for (const { sourceId, streamId } of streams)
      offer.run({
        source: sourceId,
        stream: streamId,
        content,
        now,
      });
  })();
}

/**
 * Hand a source's passes to a re-read of the whole source that is starting:
 * it brings what they would. `streamId` limits it to one stream. With
 * `content`, that content's pass is recorded even where none was, so the
 * re-read can be followed as the pass it was asked for as.
 */
export function carryContentPassesByWholeRead(
  db: Db,
  sourceId: string,
  streamId: string | undefined,
  asked?: { content: ResyncContent; streamIds: readonly string[] },
): void {
  const now = new Date().toISOString();
  if (asked) {
    const insert = db.prepare(
      `INSERT OR IGNORE INTO source_content_passes
         (source_id, device_id, content, state, updated_at)
       VALUES (?, ?, ?, 'waiting', ?)`,
    );
    for (const stream of asked.streamIds) insert.run(sourceId, stream, asked.content, now);
  }
  db.prepare(
    `UPDATE source_content_passes SET
       state = 'waiting', whole = 1, cursor = NULL, cursor_device_id = NULL,
       requested_at = $now, updated_at = $now, seen = 0, added = 0, failed = 0, gone = 0,
       reason = NULL
     WHERE source_id = $source AND ($stream IS NULL OR device_id = $stream)
       AND (state != 'done' OR content = $content)`,
  ).run({
    now,
    source: sourceId,
    stream: streamId ?? null,
    content: asked?.content ?? null,
  });
}

/** A page of the whole read committed: the passes it carries are running, or done after its last. */
export function advanceWholeContentPasses(
  db: Db,
  sourceId: string,
  streamId: string,
  hasMore: boolean,
): void {
  const state: ContentPassState = hasMore ? "running" : "done";
  db.prepare(
    `UPDATE source_content_passes SET state = $state, updated_at = $now
      WHERE source_id = $source AND device_id = $stream AND whole = 1
        AND state IN ('waiting', 'running') AND state != $state`,
  ).run({ state, now: new Date().toISOString(), source: sourceId, stream: streamId });
}

export interface ContentPassCommit {
  sourceId: string;
  streamId: string;
  content: ResyncContent;
  requestedAt: string;
  /** The device whose position `cursor` is. */
  deviceId: string;
  /** The cursor row and write epoch of the sync that ran the page. */
  cursorRow: string;
  wipeEpoch?: number;
  outcome: "running" | "done" | "failed";
  /** The position after the page; omitted when a failure left it where it was. */
  cursor?: Record<string, unknown>;
  /** What the page adds to the pass's counts. */
  seen: number;
  added: number;
  failed: number;
  /** Of the failed ones, how many no later pass can read either. */
  gone?: number;
  /** Why the pass has failed, as the owner is told it. */
  reason?: string;
}

/**
 * Move a pass past a page that is stored. False when the pass is no longer the
 * one that was read. A page always leads to another position while there is
 * more to read, so one that leads to where the pass stands is a page whose
 * answer was lost, sent again: it is counted already. A member that takes over
 * a pass in a replica of its own reads it from the start, so the counts start
 * anew with its first page. A copy sent since the pass was asked for counts as
 * added whoever sent it. A document counts only for the member that wrote it,
 * so the PDFs added before stay in the count.
 */
export function commitContentPass(db: Db, commit: ContentPassCommit): boolean {
  const fence = db
    .prepare<[string, string], { epoch: number }>(
      "SELECT epoch FROM source_wipe_epoch WHERE source_id = ? AND device_id = ?",
    )
    .get(commit.sourceId, commit.cursorRow);
  if ((fence?.epoch ?? 0) !== (commit.wipeEpoch ?? 0)) return false;
  const position =
    commit.cursor === undefined ? null : sourceContentPassCursorCodec.serialize(commit.cursor);
  const counted =
    commit.outcome === "running" &&
    position !== null &&
    db
      .prepare(
        `SELECT 1 FROM source_content_passes
          WHERE source_id = ? AND device_id = ? AND content = ? AND requested_at = ?
            AND cursor = ? AND cursor_device_id = ?`,
      )
      .get(
        commit.sourceId,
        commit.streamId,
        commit.content,
        commit.requestedAt,
        position,
        commit.deviceId,
      ) !== undefined;
  const ownReplica = commit.cursorRow !== commit.streamId;
  return (
    db
      .prepare(
        `UPDATE source_content_passes SET
           state = $state,
           cursor = CASE WHEN $keep THEN cursor ELSE $cursor END,
           cursor_device_id = CASE WHEN $keep THEN cursor_device_id ELSE $device END,
           updated_at = $now,
           seen = $seen + CASE WHEN $takesOver AND cursor_device_id != $device THEN 0 ELSE seen END,
           added = $added + CASE WHEN $takesOver AND cursor_device_id != $device
                                  AND content = 'pictures' THEN 0 ELSE added END,
           failed = $failed + CASE WHEN $takesOver AND cursor_device_id != $device THEN 0 ELSE failed END,
           gone = $gone + CASE WHEN $takesOver AND cursor_device_id != $device THEN 0 ELSE gone END,
           reason = $reason
         WHERE source_id = $source AND device_id = $stream AND content = $content
           AND requested_at = $requested AND whole = 0 AND state IN ('waiting', 'running')`,
      )
      .run({
        state: commit.outcome,
        keep: commit.cursor === undefined ? 1 : 0,
        takesOver: ownReplica && commit.cursor !== undefined ? 1 : 0,
        cursor: position,
        device: commit.deviceId,
        now: new Date().toISOString(),
        seen: counted ? 0 : commit.seen,
        added: counted ? 0 : commit.added,
        failed: counted ? 0 : commit.failed,
        gone: counted ? 0 : (commit.gone ?? 0),
        reason: commit.outcome === "failed" ? (commit.reason ?? null) : null,
        source: commit.sourceId,
        stream: commit.streamId,
        content: commit.content,
        requested: commit.requestedAt,
      }).changes > 0
  );
}

/** What asking to stop a pass came to; `whole-source` when it is one that cannot be. */
export type ContentPassCancel = "cancelled" | "none" | "whole-source";

/**
 * Stop a source's pass that is waiting or running. What it already stored
 * stays. Pictures go back to being offered, since some still have no copy.
 *
 * One carried by a re-read of the whole source is not stopped. That read is the
 * source's own sync: its cursor was reset when it was asked for, and nothing
 * short of finishing brings the source back to where it only reads what is new.
 */
export function cancelContentPass(
  db: Db,
  sourceId: string,
  content: ResyncContent,
): ContentPassCancel {
  return db.transaction((): ContentPassCancel => {
    const reading = listContentPasses(db, sourceId).some(
      (pass) => pass.content === content && isWholeRead(pass),
    );
    if (reading) return "whole-source";
    const live = "source_id = ? AND content = ? AND state IN ('waiting', 'running')";
    const stop =
      content === "pictures"
        ? db.prepare(
            `UPDATE source_content_passes SET
               state = 'offered', cursor = NULL, cursor_device_id = NULL,
               requested_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
               seen = 0, added = 0, failed = 0, gone = 0
             WHERE ${live}`,
          )
        : db.prepare(`DELETE FROM source_content_passes WHERE ${live}`);
    return stop.run(sourceId, content).changes > 0 ? "cancelled" : "none";
  })();
}

/** Whether a re-read of the whole source is carrying the pass out now. */
export function isWholeRead(pass: StoredContentPass): boolean {
  return pass.whole && isUnderWay(pass);
}

/** Whether a pass was asked for and has not ended. */
export function isUnderWay({ state }: Pick<StoredContentPass, "state">): boolean {
  return state === "waiting" || state === "running";
}

/** Forget the passes of a wiped source, or of one of its streams. */
export function clearContentPasses(db: Db, sourceId: string, streamId?: string): void {
  if (streamId === undefined)
    db.prepare("DELETE FROM source_content_passes WHERE source_id = ?").run(sourceId);
  else
    db.prepare("DELETE FROM source_content_passes WHERE source_id = ? AND device_id = ?").run(
      sourceId,
      streamId,
    );
}

/** Move the shared stream's passes with its documents when a source becomes partitioned. */
export function moveSharedContentPasses(db: Db, sourceId: string, streamId: string): void {
  db.prepare(
    "UPDATE OR REPLACE source_content_passes SET device_id = ? WHERE source_id = ? AND device_id = ''",
  ).run(streamId, sourceId);
}
