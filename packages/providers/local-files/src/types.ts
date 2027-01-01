// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { DOCUMENT_CONTINUATION_MAX_PARTS } from "@omnesis/types";

/**
 * Sync state for the Local Files source.
 *
 * Paths are absolute (independent of root ordering); the `stableId` is the
 * externalId emitted to the gateway so renames and moves don't churn the
 * corpus. Identity ladder mirrors Obsidian: a just-vanished file with a
 * matching `(rawHash, size)` is a pure move, a matching inode is a
 * rename-plus-edit, otherwise a persisted opaque ID. Filesystem device numbers are observations,
 * never the identity of a newly indexed document.
 */
export interface LocalFileState {
  mtime: number;
  contentHash: string;
  /**
   * Hash of the raw extracted text (not the rendered wrapper, which embeds
   * the display path). Rename detection matches on this: a pure move leaves
   * the bytes — and this hash — unchanged. For a picture, which may hold no
   * text, it is the hash of the file itself. Empty for terminally skipped
   * files, which never match by hash (only by inode).
   */
  rawHash: string;
  size: number;
  inode: number;
  device: number;
  /** Exact Windows volume/file identity; absent in legacy and POSIX state. */
  fileIdentity?: string;
  stableId: string;
  /** Partition stamped on the last emitted document; absent on installed legacy state. */
  partitionKey?: string;
  /**
   * How many documents the file's text took when more than one. An unchanged
   * file is not read again, so this is the only record of the further
   * documents every inventory has to name beside `stableId`.
   */
  parts?: number;
  /**
   * Terminal skip recorded so the file leaves the sync queue: `too-large`,
   * `no-text`, `unextractable`, `unreadable`. Retried when the file changes
   * or the skip ages past SKIP_RETRY_MS. {@link UNOPENED} is retried every
   * cycle, and {@link LEFT_OUT} only when the file changes. Absent for indexed
   * files.
   */
  skipped?: string;
  /** Wall-clock ms when the skip was recorded. */
  skippedAt?: number;
  /**
   * Set while the file is gone from a folder that read in full: its identity
   * is kept in case it returns, and its document is left out of every
   * snapshot. `since` is when it was first missed under the current reading of
   * its disk, and `diskAway` that the disk holding it may not be there.
   */
  missing?: { since: number; diskAway: boolean };
}

/**
 * How long a file must have been gone, between two scans that both read its
 * folder in full, before its document is deleted. Longer than a save or a sync
 * program takes to put a file back, shorter than the source's own interval.
 */
export const DELETION_CONFIRM_MS = 10 * 60 * 1000;

/** Documents one page deletes, so a cleared-out folder is not one long write. */
export const DELETIONS_PER_PAGE = 500;

/** How long an emptied folder is worth pointing out. */
export const HELD_NOTICE_MS = 48 * 60 * 60 * 1000;

/** The same file and identity, with nothing read from it yet. */
export function toReadAgain(state: LocalFileState): LocalFileState {
  return { ...state, mtime: -1, contentHash: "", skipped: undefined, skippedAt: undefined };
}

/**
 * How many documents a tracked file stands for. Anything a stored state holds
 * that is not a count of two or more is one document.
 */
export function partsOf(state: Pick<LocalFileState, "parts">): number {
  const parts = state.parts;
  return typeof parts === "number" &&
    Number.isInteger(parts) &&
    parts >= 2 &&
    parts <= DOCUMENT_CONTINUATION_MAX_PARTS
    ? parts
    : 1;
}

/**
 * The skip of a file that would not open: closed to this account, or held by
 * another program. Allowing it changes neither its time nor its size, and
 * trying costs one refused open, so every cycle tries again.
 */
export const UNOPENED = "unopened";

/** The skip of a picture judged to be decoration, which another look would judge the same. */
export const LEFT_OUT = "decoration";

/** A terminally skipped file is retried after this long (config may change). */
export const SKIP_RETRY_MS = 24 * 60 * 60 * 1000;

export interface LocalFilesSyncCursor {
  version: 1;
  fileMap: Record<string, LocalFileState>;
  /**
   * Queue size pinned on the first page of a cycle so progress stays stable
   * across pages. Cleared when the cycle ends with `hasMore: false`.
   */
  cycleQueueTotal?: number;
  /**
   * Queued files the cycle has worked through so far, emitted or skipped, so
   * progress reports the cycle's position rather than the current page's
   * count. Cleared with `cycleQueueTotal` when the cycle ends.
   */
  cycleProcessed?: number;
  /** Wall-clock ms of the cycle's first page. Cleared with `cycleQueueTotal`. */
  cycleStartedAt?: number;
  // Paging slices the recomputed queue from zero: every attempted file is
  // either indexed or recorded as skipped, so resolved files leave the
  // queue and each page advances. No offset is needed.
  [key: string]: unknown;
}

export interface LocalFileEntry {
  /** Absolute, symlink-resolved path. */
  absolutePath: string;
  /** Display path, home-relative (`~/Documents/…`) when under home. */
  displayPath: string;
  /** Root-relative directory segments, for tags. */
  dirSegments: string[];
  mimeType: string;
  via: "text" | "extract" | "picture";
  mtime: number;
  ctime: number;
  size: number;
  inode: number;
  device: number;
  /** Exact Windows volume/file identity; absent in legacy and POSIX state. */
  fileIdentity?: string;
}
