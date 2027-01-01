// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { AttachmentInfo } from "@omnesis/core";

/**
 * Per-file state tracked across sync cycles. Path is the lookup key; the
 * `stableId` is what's emitted as `externalId` on the document so a rename
 * doesn't break trigger history, link-graph backlinks, or annotations.
 *
 * `size` and `contentHash` are the rename-detection key — when a path
 * disappears and another path appears with the same `(size, contentHash)`
 * we treat the new path as a rename of the old and reuse its stableId.
 *
 * `fileIdentity` preserves the exact volume/inode pair for rename detection
 * and guarded reads. The numeric `inode` remains for installed-state compatibility
 * and the existing external-ID spelling when it is an exact safe integer.
 */
export interface ObsidianFileState {
  mtime: number;
  contentHash: string;
  size: number;
  inode: number;
  /** Exact volume/file identity; absent in installed numeric-only cursors. */
  fileIdentity?: string;
  stableId: string;
  /**
   * {@link OBSIDIAN_RENDER_VERSION} this note was last emitted under. Absent
   * on state written before the version existed, which reads as stale.
   */
  renderVersion?: number;
  /**
   * The links of the files the note embeds, as written. Absent until they
   * were looked for, and on a host that reads no attachments.
   */
  embeds?: string[];
  /** The files those links meant at the last sync, and what became of each. */
  files?: ObsidianEmbeddedFile[];
}

/** One file a note embeds. */
export interface ObsidianEmbeddedFile {
  /** Vault-relative, with forward slashes. */
  path: string;
  /** The version this record is about; absent while the file was never on this computer. */
  version?: { mtime: number; size: number };
  /** Its place among the note's files alike in name, size and type; 0 when absent. */
  seq?: number;
  state: "pending" | "done";
  /** Why it has no text, once that is known. */
  reason?: AttachmentInfo["reason"];
  /** What keeps it from being opened, when that is for the owner to know. */
  error?: "not-downloaded" | "refused";
  /** Failed attempts, and the earliest time of the next, in epoch milliseconds. */
  attempts?: number;
  nextAttempt?: number;
  /** The attachment documents the gateway holds of it, perhaps of an earlier version. */
  held?: {
    /** The attachment id in their external ids. */
    id: string;
    parts: number;
    /** One document saying what the file is, since no text was read from it. */
    described?: true;
    /** Some pages of this version still wait for OCR. */
    partial?: true;
  };
}

/**
 * Sync cursor for Obsidian Notes source.
 *
 * `version: 2` marks the cursor as using stable identities (frontmatter.id
 * → rename-detection → inode). A missing or older version triggers a
 * one-time wipe-and-resync: every previous externalId (which was the
 * path) is emitted as a deletion and every current note is re-emitted
 * with its new stable externalId. This one-time wipe-and-resync on the
 * first upgrade is an accepted trade-off.
 */
export interface ObsidianSyncCursor {
  version?: 2;
  fileMap: Record<string, ObsidianFileState>;
  /**
   * Files queued for processing at the start of the current sync cycle,
   * pinned across pages so the progress bar's `total` stays stable. Cleared
   * when the cycle ends with `hasMore: false`.
   */
  cycleQueueTotal?: number;
  /**
   * The furthest position the current cycle has reported, so a note queued
   * again mid-cycle never moves the bar backwards. Cleared with
   * `cycleQueueTotal`; a value that is not a number counts as 0.
   */
  cycleProcessed?: number;
  /**
   * Documents the vault's notes stopped having earlier in the current cycle:
   * identities that notes at tracked paths gave up, and attachment documents
   * of files no longer embedded. Carried until every note was read, then
   * deleted unless a live note holds them.
   */
  supersededStableIds?: string[];
  /**
   * One-time migration deletions (old path-shaped externalIds) carried
   * through subsequent pages of the migration cycle so the gateway sees
   * the full set on the final page (`hasMore: false`).
   */
  pendingMigrationDeletes?: string[];
  [key: string]: unknown;
}

/**
 * A parsed Obsidian note with extracted metadata.
 */
export interface ParsedNote {
  relativePath: string;
  title: string;
  content: string;
  rawContent: string;
  frontmatter: Record<string, unknown> | null;
  tags: string[];
  links: string[];
  ctime: number;
  mtime: number;
  /**
   * Stable identity for the note, computed once at sync-time:
   *   1. `frontmatter.id` if the user (or a UUID/Templater plugin) set one
   *      and no other live note holds it (a note that moved holds its own),
   *   2. otherwise a previously-tracked stableId carried over via
   *      rename-detection (matching `(size, contentHash)` of a just-
   *      disappeared path),
   *   3. otherwise `inode:<n>` for safe integer file IDs or
   *      `inode:<device>:<inode>` for full-width filesystem IDs.
   *
   * This is the externalId emitted to the gateway. The relative path is
   * NOT the externalId.
   */
  stableId: string;
}
