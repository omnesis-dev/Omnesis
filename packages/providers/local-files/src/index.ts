// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import picomatch from "picomatch";
import {
  createLogger,
  computeContentHash,
  resolveAttachmentConfig,
  shouldExtractAttachment,
  isFileOfContent,
  toErrorMessage,
  type AttachmentExtractionConfig,
  type ExtractionResult,
  isDecorativePicture,
} from "@omnesis/core";
import {
  defineSource,
  isCollectionBlocked,
  expandHostPath,
  directoryFilterList,
  probeTreeReadAccess,
  probeRootReadAccess,
  syncPage,
  SnapshotEnumeration,
  resolveSourceState,
  config as configSchema,
  FilterListNotReadyError,
  withFilterLists,
  canReadContent,
  readAttachmentWithPicture,
  type ContentPassPage,
  type SourceInstance,
  type SyncCursor,
  type SyncProgress,
} from "@omnesis/source-sdk";
import {
  continuationExternalIds,
  isTransientSyncError,
  SyncError,
  type DocumentInput,
  type ResyncContent,
  type SyncIssue,
} from "@omnesis/types";
import { FileIdentityStore } from "./identity-store.js";
import {
  ALLOWED_EXTENSIONS,
  icloudPlaceholderTarget,
  isIcloudPlaceholder,
  MIN_DIRECT_TEXT_CEILING_BYTES,
  PAGE_TEXT_BUDGET_CHARS,
  MAX_INDEXED_FILES,
  MAX_INDEXED_PICTURES,
  MAX_SCAN_DEPTH,
  MAX_SCAN_ENTRIES,
  MIN_FILE_BYTES,
  PICTURE_EXTENSIONS,
  classifyFile,
  isInMediaLibrary,
  isRefusedPath,
  isProtectedAbsolutePath,
  subtreePruneReason,
} from "./policy.js";
import { normalizeFile, type NormalizedFile } from "./normalizer.js";
import { readLocalFileBytes } from "./file-read.js";
import { exactFileIdentity, fileIdentityKey } from "./identity.js";
import { applyWindowsEntryFlags } from "./windows-entries.js";
import { createUnsafePathMatcher } from "./unsafe-paths.js";
import { containsLocalPath, sameLocalPath } from "./path-boundary.js";
import { displayLocalFilePath as displayPath, nameSome } from "./paths.js";
import { localFilesIconDataUri } from "./icons.js";
import {
  LOCAL_FILES_FOLDER_FIELD,
  localFilesDocumentEventProfile,
} from "./document-event-profile.js";
import { localFilesStateSpec } from "./state.js";
import { createDiskCheck, heldIssue, isEmptyDirectory, pendingIssue } from "./deletions.js";
import {
  DELETION_CONFIRM_MS,
  DELETIONS_PER_PAGE,
  HELD_NOTICE_MS,
  LEFT_OUT,
  SKIP_RETRY_MS,
  UNOPENED,
  partsOf,
  toReadAgain,
} from "./types.js";
import type { LocalFileEntry, LocalFileState, LocalFilesSyncCursor } from "./types.js";

const log = createLogger("source:local-files");

const CURSOR_VERSION = 1;
/**
 * Binary extraction is the expensive path (extract, embed, link, resolve
 * people per document on a single-threaded writer), so pages stay small and
 * the first full scan is a background project measured in hours, not a sync
 * that must complete.
 */
const PAGE_SIZE = 50;
/** Files one page of a resync limited to PDFs or pictures reads. */
const PASS_FILES_PER_PAGE = 10;

/** The last file a resync limited to one kind read. */
interface PassPosition {
  mtime: number;
  path: string;
}

/**
 * Where a resync limited to PDFs or pictures stands. `folders` are the ones it still owes:
 * they could not be read when it came to them, so it goes through them again,
 * alone, once it is done with the others.
 */
interface PassCursor {
  at?: PassPosition;
  folders?: string[];
}

/** What such a resync has to read, and the folders whose tracked files it cannot see. */
interface PassWork {
  files: PassFile[];
  unreadFolders: string[];
}

/** A tracked PDF or picture, with the id its document has or would have. */
interface PassFile extends PassPosition {
  file: LocalFileEntry;
  stableId: string;
}

function passCursor(cursor: SyncCursor | null): PassCursor {
  const { mtime, path, folders } = cursor ?? {};
  return {
    ...(typeof mtime === "number" && typeof path === "string" ? { at: { mtime, path } } : {}),
    ...(Array.isArray(folders)
      ? { folders: folders.filter((folder): folder is string => typeof folder === "string") }
      : {}),
  };
}

/** Last modified first; files modified at the same moment keep one order. */
function comparePass(a: PassPosition, b: PassPosition): number {
  return b.mtime - a.mtime || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

/** The tracked files a sync left out for one reason. */
function skippedPaths(fileMap: Record<string, LocalFileState>, reason: string): string[] {
  return Object.keys(fileMap).filter((path) => fileMap[path]!.skipped === reason);
}

/** The tracked files left out as too large to read, as the issue an operator sees. */
function oversizedIssue(
  fileMap: Record<string, LocalFileState>,
  maxSizeBytes: number,
): SyncIssue | undefined {
  const paths = skippedPaths(fileMap, "too-large");
  const count = paths.length;
  if (count === 0) return undefined;
  const limit = Math.max(MIN_DIRECT_TEXT_CEILING_BYTES, maxSizeBytes);
  const mib = Math.round((limit / (1024 * 1024)) * 10) / 10;
  const many = count !== 1;
  return {
    scope: "item",
    kind: "unknown",
    code: "local-files-oversized-file",
    count,
    message: `${count} file${many ? "s are" : " is"} too large to read and ${many ? "are" : "is"} not indexed: larger than the ${mib} MiB this source reads: ${nameSome(paths)}.`,
  };
}

/** More pictures than this source reads, as the issue an operator sees. */
function pictureLimitIssue(count: number): SyncIssue | undefined {
  if (count === 0) return undefined;
  return {
    scope: "item",
    kind: "unknown",
    code: "local-files-picture-limit",
    count,
    message: `${count} picture${count === 1 ? " is" : "s are"} not read: these folders hold more than the ${MAX_INDEXED_PICTURES.toLocaleString("en")} this source reads. Leave some folders out with the Exclude setting to choose which.`,
  };
}

/** Why a folder holding folders that would not list was not read in full. */
function closedFoldersReason(folders: readonly string[]): string | undefined {
  if (folders.length === 0) return undefined;
  const more = folders.length > 1 ? ` and ${folders.length - 1} more` : "";
  return `Unreadable directory ${folders[0]}${more}`;
}

/** What to say when the only thing in the way is folders that are gone. */
function missingRootsReport(roots: string[]): Pick<SyncIssue, "message" | "remediation"> {
  const many = roots.length !== 1;
  return {
    message: `${many ? "These folders are" : "This folder is"} no longer on this computer: ${nameSome(roots)}.`,
    remediation: {
      summary: "What Omnesis already collected from there is kept.",
      steps: [
        "Put the folder back or reconnect its disk, and collecting continues by itself.",
        "If it moved, choose its new place in this source's settings.",
      ],
      restartRequired: false,
    },
  };
}

/** The files that would not open, by name, as the issue an operator sees. */
function unopenedIssue(fileMap: Record<string, LocalFileState>): SyncIssue | undefined {
  const paths = skippedPaths(fileMap, UNOPENED);
  if (paths.length === 0) return undefined;
  const many = paths.length !== 1;
  return {
    scope: "item",
    kind: "permission",
    code: "local-files-unopened-file",
    count: paths.length,
    message: `${paths.length} file${many ? "s" : ""} could not be opened, so ${many ? "their" : "its"} current content is not indexed: ${nameSome(paths)}.`,
    remediation: {
      summary: `Omnesis tries ${many ? "these files" : "this file"} again at every sync.`,
      steps: [
        "Allow your account to read the file, or close the program that keeps it open.",
        "To leave it out, add it to this source's Exclude setting.",
      ],
      restartRequired: false,
    },
  };
}

/** MIME types routed through the extraction pipeline (everything allow-listed but plain text). */
const PICTURE_MIME_TYPES = [...new Set(Object.values(PICTURE_EXTENSIONS))];
const EXTRACT_MIME_TYPES = Object.values(ALLOWED_EXTENSIONS).filter(
  (m) => !["text/plain", "text/markdown", "text/csv", "application/json"].includes(m),
);

/**
 * Refusal reason for a protected configuration root or vault. A
 * root pointed at one would index nothing — the walk prunes those subtrees
 * — so callers refuse it with the reason instead of a silently empty
 * source. No walk-up: a folder inside a vault the operator names explicitly
 * is their choice. Both the literal path and its target are checked so a
 * symlinked root into a vault cannot slip past validation only to prune to
 * empty at walk time.
 */
function rootRefusal(path: string, label: string): string | null {
  const candidates = new Set([path]);
  try {
    candidates.add(realpathSync(path));
  } catch {
    // Unresolvable here: the existence check reports it, not this one.
  }
  for (const candidate of candidates) {
    if (isProtectedAbsolutePath(candidate))
      return `Directory is a protected system or configuration location: ${label}`;
    if (existsSync(join(candidate, ".obsidian"))) {
      return `Directory is an Obsidian vault, indexed by the Obsidian source instead: ${label}`;
    }
  }
  return null;
}

interface ScanResult {
  permissionDenied?: true;
  files: LocalFileEntry[];
  /**
   * Absolute paths of files that are present but were not indexed this cycle:
   * iCloud placeholders, and anything the walk could not read for a reason
   * that is not the operator asking for it to be left out. Never emitted,
   * never treated as gone.
   */
  placeholders: string[];
  /** Observed unsafe lexical aliases; retain only prior records under these prefixes. */
  unsafePaths: string[];
  /**
   * Why each root the scan could not read in full stopped short, by root.
   *
   * Attributed rather than pooled into one flag, because "the external drive
   * holding one root is unmounted" and "the whole disk is unreadable" are
   * different facts and only the second one should stop this source noticing
   * that a file in an unaffected folder was deleted.
   */
  gaps: Map<string, string>;
  /** The roots among `gaps` that are not on this computer at all. */
  missingRoots: string[];
  /**
   * Every directory the walk went into, by its resolved path, whether or not
   * it holds a file worth indexing. They are what the source lists as folders.
   */
  directories: string[];
  /** New pictures passed over because the scan already held as many as it takes. */
  picturesOverLimit: number;
  stats: { skipped: Record<string, number>; unreadable: number };
}

/** Which pictures a scan takes up. */
interface PictureScope {
  /** Whether pictures not tracked yet are. */
  takesNew: boolean;
  /** Those last modified before this are too old to read, and take no room. */
  cutoffMs: number | null;
  /** How many more new ones fit beside the tracked ones. */
  room: number;
  /**
   * The path and the file identity of each tracked picture. These are always
   * listed, moved ones too, so switching pictures off deletes none.
   */
  tracked: ReadonlySet<string>;
}

function pictureScope(
  known: Record<string, LocalFileState>,
  { takesNew, cutoffMs }: Pick<PictureScope, "takesNew" | "cutoffMs">,
): PictureScope {
  const tracked = new Set<string>();
  let count = 0;
  for (const [path, file] of Object.entries(known)) {
    const verdict = classifyFile(basename(path));
    if (verdict.kind === "skip" || verdict.via !== "picture") continue;
    count += 1;
    tracked.add(path);
    if (file.inode > 0 && !file.missing) tracked.add(fileIdentityKey(file));
  }
  return { takesNew, cutoffMs, room: Math.max(0, MAX_INDEXED_PICTURES - count), tracked };
}

interface WalkState {
  permissionDenied?: true;
  pictureScope: PictureScope;
  pictures: number;
  picturesOverLimit: number;
  files: LocalFileEntry[];
  placeholders: string[];
  unsafePaths: string[];
  /**
   * Files the walk saw but did not index, for a reason that says nothing
   * about whether they should stay in the corpus.
   *
   * Kept apart from the deliberate exclusions: an operator who excludes a
   * folder means those documents to go, while a file that was momentarily
   * unstattable, gained a hard link, or was caught mid-rewrite is simply
   * there. Both look identical to a scan that only records what it indexed,
   * and under a snapshot the difference is whether the document survives.
   */
  presentButUnread: string[];
  entries: number;
  /**
   * Why the root currently being walked stopped short. Set once and read as
   * the signal to unwind that root's recursion; cleared before the next root.
   */
  rootFailure?: string;
  /** Folders under the root being walked that would not list; the walk goes on without them. */
  closedFolders: string[];
  /**
   * A ceiling that applies to the scan as a whole rather than to one root.
   *
   * The entry and file counters are shared, so whichever root is being walked
   * when one runs out is not the root at fault. Once this is set no remaining
   * root can be vouched for either, since the walk stops before reaching them.
   */
  ceiling?: string;
  skipped: Record<string, number>;
  unreadable: number;
  /** Resolved absolute paths already collected (symlink alias dedupe). */
  seen: Set<string>;
  /** Resolved paths of the directories walked so far. */
  directories: Set<string>;
}

function countSkip(state: WalkState, reason: string): void {
  state.skipped[reason] = (state.skipped[reason] ?? 0) + 1;
}

/**
 * Walk one root, collecting allow-listed files. Symlinked subdirectories are
 * followed with cycle detection but must resolve inside a declared root;
 * symlinked files resolving outside are refused. Every early exit that hides
 * part of the tree marks the scan incomplete so no deletions are asserted.
 *
 * `dir` is the path the walk reached the directory by and `resolvedDir` where
 * it really is; the two differ below a symlinked directory.
 */
function walkDir(
  dir: string,
  resolvedDir: string,
  root: string,
  depth: number,
  visited: Set<string>,
  isInside: (path: string) => string | null,
  isExcluded: (relToCwd: string) => boolean,
  state: WalkState,
): void {
  if (state.rootFailure || state.ceiling) return;
  if (depth > MAX_SCAN_DEPTH) {
    state.rootFailure = `Max depth ${MAX_SCAN_DEPTH} exceeded under ${displayPath(dir)}`;
    return;
  }
  let dirents;
  try {
    dirents = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (isCollectionBlocked(error)) state.permissionDenied = true;
    state.unreadable += 1;
    if (depth === 0) state.rootFailure = `Unreadable directory ${displayPath(dir)}`;
    else state.closedFolders.push(displayPath(dir));
    return;
  }
  // Policy prune, not an error: the scan stays complete, so pruned files
  // simply read as disappeared and previously indexed ones are cleaned up
  // by the cautious-deletion path.
  const pruneReason = subtreePruneReason(dirents.map((d) => d.name));
  if (pruneReason) {
    countSkip(state, pruneReason);
    return;
  }
  state.directories.add(resolvedDir);

  for (const entry of dirents) {
    if (state.rootFailure || state.ceiling) return;
    state.entries += 1;
    if (state.entries > MAX_SCAN_ENTRIES) {
      state.ceiling = `Scan entry ceiling ${MAX_SCAN_ENTRIES} hit`;
      return;
    }
    if (state.files.length - state.pictures >= MAX_INDEXED_FILES) {
      state.ceiling = `File ceiling ${MAX_INDEXED_FILES} hit`;
      return;
    }

    const fullPath = join(dir, entry.name);
    // Root-relative, slash-separated: the policy and the exclude globs both
    // read this shape.
    const relPath = relative(root, fullPath).split(sep).join("/");

    let isDir = entry.isDirectory();
    let isFile = entry.isFile();
    if (entry.isSymbolicLink()) {
      let resolvedTarget: string;
      try {
        resolvedTarget = realpathSync(fullPath);
      } catch (error) {
        if (isCollectionBlocked(error)) state.permissionDenied = true;
        countSkip(state, "dangling-symlink");
        continue;
      }
      if (!isInside(resolvedTarget)) {
        countSkip(state, "symlink-outside-root");
        state.unsafePaths.push(fullPath);
        continue;
      }
      try {
        const target = statSync(resolvedTarget);
        isDir = target.isDirectory();
        isFile = target.isFile();
      } catch (error) {
        if (isCollectionBlocked(error)) state.permissionDenied = true;
        countSkip(state, "dangling-symlink");
        continue;
      }
    }

    if (isDir) {
      if (isRefusedPath(relPath)) {
        countSkip(state, "refused-dir");
        continue;
      }
      if (isExcluded(relPath)) {
        countSkip(state, "excluded");
        continue;
      }
      let resolved: string;
      try {
        resolved = realpathSync(fullPath);
      } catch (error) {
        if (isCollectionBlocked(error)) state.permissionDenied = true;
        countSkip(state, "dangling-symlink");
        continue;
      }
      if (!isInside(resolved)) {
        countSkip(state, "directory-outside-root");
        state.unsafePaths.push(fullPath);
        continue;
      }
      if (isProtectedAbsolutePath(resolved)) {
        if (relative(fullPath, resolved) !== "") state.unsafePaths.push(fullPath);
        countSkip(state, "protected-directory");
        continue;
      }
      if (process.platform === "win32" && relative(fullPath, resolved) !== "") {
        // Windows keeps junctions such as `Documents\My Music` that refuse to
        // be listed. What one leads to inside a declared folder is walked
        // where it really is.
        countSkip(state, "alias");
        continue;
      }
      if (visited.has(resolved)) {
        countSkip(state, "symlink-cycle");
        continue;
      }
      visited.add(resolved);
      walkDir(fullPath, resolved, root, depth + 1, visited, isInside, isExcluded, state);
    } else if (isFile) {
      // Ahead of every refusal below, because an evicted iCloud file is a
      // hidden file by construction and `isRefusedPath` refuses hidden files.
      // Reaching this only after that gate meant no placeholder was ever
      // recognised, and an evicted file read as a deleted one.
      if (isIcloudPlaceholder(entry.name)) {
        try {
          // Recorded under the name the file has when its bytes come back,
          // which is the name everything this source stored is keyed on.
          state.placeholders.push(join(realpathSync(dir), icloudPlaceholderTarget(entry.name)));
        } catch (error) {
          if (isCollectionBlocked(error)) state.permissionDenied = true;
          countSkip(state, "dangling-symlink");
        }
        continue;
      }
      if (isRefusedPath(relPath)) {
        countSkip(state, "refused");
        continue;
      }
      if (isExcluded(relPath)) {
        countSkip(state, "excluded");
        continue;
      }
      const verdict = classifyFile(entry.name);
      if (verdict.kind === "skip") {
        countSkip(state, verdict.reason);
        continue;
      }
      const isPicture = verdict.via === "picture";
      if (isPicture && isInMediaLibrary(relPath)) {
        countSkip(state, "media-library");
        continue;
      }
      if (isPicture && !state.pictureScope.takesNew && state.pictureScope.tracked.size === 0) {
        countSkip(state, "picture");
        continue;
      }
      let resolvedPath: string;
      try {
        resolvedPath = realpathSync(fullPath);
      } catch (error) {
        if (isCollectionBlocked(error)) state.permissionDenied = true;
        countSkip(state, "dangling-symlink");
        continue;
      }
      if (!isInside(resolvedPath)) {
        countSkip(state, "symlink-outside-root");
        state.unsafePaths.push(fullPath);
        continue;
      }
      if (isProtectedAbsolutePath(resolvedPath)) {
        if (relative(fullPath, resolvedPath) !== "") state.unsafePaths.push(fullPath);
        countSkip(state, "protected-file");
        continue;
      }
      let stat;
      let fileIdentity: string | undefined;
      try {
        stat = statSync(resolvedPath);
        if (process.platform === "win32")
          fileIdentity = exactFileIdentity(statSync(resolvedPath, { bigint: true }));
      } catch (error) {
        if (isCollectionBlocked(error)) state.permissionDenied = true;
        // There, and momentarily unreadable — a permission that changed, an
        // I/O error. Carried as present so a transient failure cannot be
        // mistaken for the file being gone.
        state.presentButUnread.push(resolvedPath);
        countSkip(state, "unstatable");
        continue;
      }
      const { takesNew, tracked, cutoffMs } = state.pictureScope;
      const isNewPicture =
        isPicture &&
        !tracked.has(resolvedPath) &&
        !tracked.has(fileIdentityKey({ inode: stat.ino, device: stat.dev, fileIdentity }));
      if (isNewPicture && !takesNew) {
        countSkip(state, "picture");
        continue;
      }
      // An icon is known by its size, without opening it or giving it a place.
      if (isNewPicture && isDecorativePicture({ bytes: stat.size })) {
        countSkip(state, LEFT_OUT);
        continue;
      }
      if (isNewPicture && cutoffMs !== null && stat.mtimeMs < cutoffMs) {
        countSkip(state, "too-old");
        continue;
      }
      if (stat.nlink !== 1) {
        // A second name appeared for a file this source may already have
        // indexed — a backup tool, an `ln`. The file itself is untouched.
        state.presentButUnread.push(resolvedPath);
        countSkip(state, "hardlink");
        continue;
      }
      if (state.seen.has(resolvedPath)) {
        // Same bytes reachable twice (symlink alias inside the roots):
        // indexing both would emit two documents with one stableId and the
        // gateway rejects the page. First path wins.
        countSkip(state, "duplicate-path");
        continue;
      }
      state.seen.add(resolvedPath);
      if (stat.size < MIN_FILE_BYTES) {
        // Truncated to nothing rather than removed — a file being rewritten,
        // a download in flight. It is on the disk, so it is not a deletion.
        state.presentButUnread.push(resolvedPath);
        countSkip(state, "empty");
        continue;
      }
      if (isNewPicture) {
        if (state.pictureScope.room === 0) {
          state.picturesOverLimit += 1;
          continue;
        }
        state.pictureScope.room -= 1;
      }
      if (isPicture) state.pictures += 1;
      const dirRel = relative(root, dir).split(sep).join("/");
      state.files.push({
        absolutePath: resolvedPath,
        displayPath: displayPath(resolvedPath),
        dirSegments: dirRel === "" ? [] : dirRel.split("/"),
        mimeType: verdict.mimeType,
        via: verdict.via,
        mtime: stat.mtimeMs,
        ctime: stat.ctimeMs,
        size: stat.size,
        inode: stat.ino,
        device: stat.dev,
        ...(fileIdentity === undefined ? {} : { fileIdentity }),
      });
    }
  }
}

/** Which canonical root contains `path`, or null when none does. */
function createContainmentChecker(roots: string[]): (path: string) => string | null {
  return (path: string): string | null => {
    for (const root of roots) {
      if (containsLocalPath(root, path)) return root;
    }
    return null;
  };
}

/**
 * Whether the file at a recorded path may hold other bytes than the ones last
 * read. A modification time alone misses a save inside one filesystem
 * timestamp tick — an editor's temporary file renamed over the original, or a
 * rewrite on a filesystem with whole-second times — and a missed change stays
 * missed until the next edit. A new file at the path or a new length gives
 * such a save away. A skip's record may keep the stat of an earlier read (an
 * unreadable file keeps its last document's), so a skipped file is retried on
 * its modification time or its age.
 */
function changedOnDisk(prev: LocalFileState, file: LocalFileEntry): boolean {
  if (prev.mtime !== file.mtime) return true;
  if (prev.skipped) return false;
  return prev.size !== file.size || fileIdentityKey(prev) !== fileIdentityKey(file);
}

/**
 * Stable identity ladder, mirroring Obsidian minus frontmatter: a
 * just-vanished file with a matching `(rawHash, size)` is a pure move (the
 * bytes didn't change — the rendered content hash can't be used here because
 * it embeds the display path); a matching inode is a rename-plus-edit; a new
 * inode at a path whose old inode is gone from the scan is the same file saved
 * the way most editors save — a temporary file renamed over the original —
 * and keeps the identity the path had; otherwise a fresh opaque identity persisted independently of the cursor.
 */
function resolveStableId(
  rawHash: string,
  file: LocalFileEntry,
  disappearedByHash: Map<string, LocalFileState[]>,
  disappearedByInode: Map<string, LocalFileState>,
  replaced: LocalFileState | undefined,
): string {
  const { inode, size } = file;
  const identity = fileIdentityKey(file);
  const candidates = disappearedByHash.get(rawHash);
  if (candidates) {
    const idx = candidates.findIndex((c) => c.size === size);
    if (idx !== -1) {
      const matched = candidates.splice(idx, 1)[0]!;
      if (candidates.length === 0) disappearedByHash.delete(rawHash);
      return matched.stableId;
    }
  }
  if (inode > 0) {
    const inodeMatch = disappearedByInode.get(identity);
    if (inodeMatch) {
      disappearedByInode.delete(identity);
      return inodeMatch.stableId;
    }
  }
  if (replaced) return replaced.stableId;
  return `file:${randomUUID()}`;
}

export default defineSource({
  id: "local-files",
  name: "Local Files",
  description: "Files on this machine — your documents, joined to what arrived by mail and cloud",
  provider: { id: "local-files", name: "Local Files" },
  permissionRequirements: [
    {
      id: "selected-folders",
      kind: "selected-folder",
      summary: "Allow access to the selected folders",
      scope: "Selected local source roots",
      blocking: true,
      actions: [{ kind: "choose-folder" }, { kind: "retry-access" }],
    },
  ],
  async probePermissionAccess({ params, signal }) {
    if (!params.roots) return { status: "unavailable" };
    let selected: unknown;
    try {
      selected = params.roots.trim().startsWith("[")
        ? JSON.parse(params.roots)
        : params.roots
            .split("\n")
            .map((value) => value.trim())
            .filter(Boolean);
    } catch {
      return { status: "unavailable" };
    }
    if (
      !Array.isArray(selected) ||
      selected.length === 0 ||
      selected.length > 32 ||
      !selected.every((value) => typeof value === "string" && value.length > 0)
    )
      return { status: "unavailable" };
    return probeRootReadAccess({
      signal,
      roots: selected.map((path) => ({ path: expandHostPath(path) })),
    });
  },
  authType: "local",
  unitName: "files",
  catalogRank: 60,
  readsAttachments: true,
  attachmentPreviews: true,
  // Its pictures are many and mostly not worth finding, so none is read until
  // the owner turns on "Keep small image copies".
  pictureCopies: "opt-in",
  contentPasses: [{ content: "pictures" }, { content: "pdfs" }],
  singleInstance: true,
  // Pinned at creation: each machine observes a genuinely distinct stream,
  // the union is the truth, and identical paths on two machines are two
  // different files. Ship partitioned — never replicated, which would let
  // two machines overwrite and delete each other's rows.
  multiDevice: { mode: "partitioned" },
  supportedPlatforms: ["darwin", "linux", "win32"],
  // Deliberately under-weighted until relevance is proven against a real
  // corpus: the disk must not swamp every search result on day one.
  defaultSourcePrior: -0.15,
  defaultSyncInterval: "60m",
  documentEventProfile: localFilesDocumentEventProfile,
  resyncCost:
    "Every file in these folders is read again on the computer that holds it: nothing is downloaded, and a large folder of PDFs can take a few hours.",
  icon: {
    sfSymbol: "folder",
    color: "#64748B",
    bgColor: "#1E293B",
    imageDataUri: localFilesIconDataUri,
  },
  contract: {
    outputRevision: 3,
    // Checked once by the host before `sync` runs, rather than re-derived on
    // every page for the lifetime of the install.
    state: localFilesStateSpec,
    apiVersion: 2,
    requires: ["snapshot-sessions"],
  },
  config: configSchema.object({
    roots: configSchema.list(
      configSchema.path({
        label: "Folder",
        mustExist: "directory",
        // Refuse vaults while the operator is still looking at the field:
        // the walk prunes them, so accepting one would create an empty source.
        check: (value, probe) => rootRefusal(probe.resolve(value), value.trim()),
      }),
      {
        change: "next-sync",
        label: "Folders to index",
        help: "One folder per line",
        // Member-scoped: these name directories on one machine, and a second
        // machine hosting this source indexes its own disk, not this one's.
        scope: "member",
        required: true,
        placeholder: "~/Documents",
      },
    ),
    exclude: configSchema.list(configSchema.string({ label: "Glob pattern" }), {
      change: "next-sync",
      separator: "newline",
      label: "Exclude",
      help: "Glob patterns to skip, relative to a folder, one per line",
      // Not a setup question: which parts of a folder are worth leaving out
      // only becomes clear after seeing what a first sync brought in.
      advanced: true,
      scope: "member",
      default: [],
    }),
  }),

  async create({
    sourceId,
    providerId,
    dataCutoff,
    config,
    sourceConfig,
    host,
  }): Promise<SourceInstance<LocalFilesSyncCursor>> {
    // The host expands a tilde and makes a relative path absolute, and it has
    // already confirmed each one is a directory. It does not canonicalise, and
    // every file this source sees has been through `realpathSync` — so a
    // trailing slash, a `.` segment, or a folder that is itself a symlink
    // would leave the two sides of every path comparison below in different
    // spellings of the same place. Canonicalising here, once, is what makes
    // "is this file in that folder?" answerable at all.
    const roots = [
      ...new Set(
        (config?.roots ?? []).map((root) => {
          try {
            // Windows gives one folder several spellings: another case, a short
            // 8.3 name, a letter mapped to a network share. Its own answer is
            // the same for all of them.
            return process.platform === "win32" ? realpathSync.native(root) : realpathSync(root);
          } catch {
            // Unreachable in practice — the host checked the folder exists —
            // but a folder that vanished between the check and here must not
            // take the source down with it. The scan reports it as a gap.
            return resolve(root);
          }
        }),
      ),
    ];
    if (roots.length === 0) throw new Error("roots is required for the Local Files source");
    for (const root of roots) {
      // The host has already confirmed the folder exists. This is the check no
      // declarative constraint expresses: a folder that became a vault
      // since it was configured would prune to nothing and read as an empty
      // source rather than a refused one.
      const refusal = rootRefusal(root, root);
      if (refusal) throw new Error(refusal);
    }
    const isInside = createContainmentChecker(roots);
    // Extglob groups such as `+(…)` stay literal: a repeated single-branch group
    // compiles to a regular expression that backtracks exponentially on an
    // ordinary file name (GHSA-fc5q-39xc-vjpf), and no picomatch release fixes it.
    const excludeMatchers = (config?.exclude ?? [])
      .filter((p) => p.length > 0)
      .map((p) => picomatch(p, { noextglob: true }));
    const isExcluded = (relPath: string): boolean =>
      excludeMatchers.some((m) => m(relPath.split(sep).join("/")));
    const extractAttachment = host?.extractAttachment;
    const identities = new FileIdentityStore(host?.stateDir);
    // Retain installed identities even when the source is paused and the
    // owner's next action clears its cursor before another ordinary sync.
    if (host?.readSyncState) {
      const { fileMap, generation } = await identities.begin();
      if (Object.keys(fileMap).length === 0) {
        const saved = await host.readSyncState();
        const previous = resolveSourceState(localFilesStateSpec, saved, {
          sourceId,
        });
        if (previous.kind === "resume" || previous.kind === "migrated") {
          await identities.write(previous.state.fileMap, generation);
        } else if (
          previous.kind === "refused" ||
          previous.kind === "rebootstrap" ||
          (previous.kind === "fresh" && saved !== null)
        ) {
          // Even an empty folder saves a versioned identity map. A non-null
          // empty checkpoint has lost that map and cannot safely mint new IDs.
          throw new Error(
            "Saved file identities could not be restored; restore source state before resyncing",
          );
        }
      }
    }

    const attachmentConfig: AttachmentExtractionConfig = resolveAttachmentConfig(
      sourceConfig as
        | {
            extractAttachments?: boolean;
            attachmentMaxSizeBytes?: number;
            attachmentTypes?: string[];
            attachmentMaxTextLength?: number;
          }
        | undefined,
      // Extraction is the point of this source; audio stays out (this is a
      // document source, not a conversation).
      { defaultEnabled: true, includeAudioTypes: false },
    );
    // Constrain the pipeline to what the allow-list admits. An explicit
    // per-source `attachmentTypes` still wins (the operator opted in).
    const explicitTypes = (sourceConfig as { attachmentTypes?: unknown } | undefined)
      ?.attachmentTypes;
    if (!explicitTypes) {
      attachmentConfig.allowedTypes = [...EXTRACT_MIME_TYPES, ...PICTURE_MIME_TYPES];
    }
    // Previews are lent only while the owner has this source keep copies.
    const pictures = host?.pictures;
    const readsPictures =
      pictures !== undefined && host?.previews !== undefined && attachmentConfig.enabled;
    const fileExtensions = Object.keys({
      ...ALLOWED_EXTENSIONS,
      ...(readsPictures ? PICTURE_EXTENSIONS : {}),
    }).map((e) => `.${e}`);

    /**
     * Which configured folder a path belongs to.
     *
     * The longest match wins, so a folder nested inside another names itself
     * rather than its parent — the two are separate claims, and a file has to
     * be in exactly one of them or the same document would be vouched for
     * twice.
     */
    const rootOf = (absolutePath: string): string | null => {
      let best: string | null = null;
      for (const root of roots) {
        const exact = absolutePath === root || absolutePath.startsWith(root + sep);
        if (!exact && (process.platform !== "win32" || !containsLocalPath(root, absolutePath)))
          continue;
        if (best === null || root.length > best.length) best = root;
      }
      return best;
    };
    // Keep existing short keys stable. Deep paths cannot fit the wire's key
    // limit, and use a deterministic identity instead of truncating collisions.
    const partitionOf = (root: string): string =>
      root.length <= 256 ? root : `root:${computeContentHash(root)}`;

    function scanRoots(known: Record<string, LocalFileState>): ScanResult {
      const state: WalkState = {
        pictureScope: pictureScope(known, { takesNew: readsPictures, cutoffMs }),
        pictures: 0,
        picturesOverLimit: 0,
        files: [],
        placeholders: [],
        unsafePaths: [],
        presentButUnread: [],
        entries: 0,
        closedFolders: [],
        skipped: {},
        unreadable: 0,
        seen: new Set<string>(),
        directories: new Set<string>(),
      };
      const gaps = new Map<string, string>();
      const missingRoots: string[] = [];
      for (const root of roots) {
        // Per root: the set exists to stop a walk looping on a symlink cycle
        // within one tree. Sharing it across roots makes a directory the
        // previous root already descended into read as a cycle in this one —
        // silently skipped rather than reported, which for a folder nested
        // inside another means its whole subtree vanishes from the claim.
        // Files reachable from two roots are deduped by `state.seen`.
        const visited = new Set<string>();
        if (state.ceiling) {
          // Not walked at all, so nothing about it is known this cycle.
          gaps.set(root, state.ceiling);
          continue;
        }
        state.rootFailure = undefined;
        state.closedFolders = [];
        try {
          const canonicalRoot = realpathSync(root);
          if (!sameLocalPath(root, canonicalRoot, "directory")) {
            gaps.set(root, "Configured folder resolves to a different location");
            continue;
          }
          if (isProtectedAbsolutePath(canonicalRoot)) {
            gaps.set(root, "Folder resolves to a protected system or configuration location");
            continue;
          }
          visited.add(canonicalRoot);
        } catch (error) {
          if (isCollectionBlocked(error)) state.permissionDenied = true;
          if ((error as NodeJS.ErrnoException).code === "ENOENT") missingRoots.push(root);
          gaps.set(root, `Root unreadable: ${displayPath(root)}`);
          continue;
        }
        walkDir(root, root, root, 0, visited, isInside, isExcluded, state);
        const failure =
          state.rootFailure ?? state.ceiling ?? closedFoldersReason(state.closedFolders);
        if (failure) gaps.set(root, failure);
      }
      return {
        files: state.files,
        placeholders: [...state.placeholders, ...state.presentButUnread],
        unsafePaths: state.unsafePaths,
        gaps,
        missingRoots,
        ...(state.permissionDenied ? { permissionDenied: true as const } : {}),
        directories: [...state.directories],
        picturesOverLimit: state.picturesOverLimit,
        stats: { skipped: state.skipped, unreadable: state.unreadable },
      };
    }

    /**
     * The directories the last sync page knew: the ones its scan walked, and
     * the ones holding a file it tracks. `undefined` before any page.
     */
    let knownDirectories: string[] | undefined;

    const cutoffMs = dataCutoff ? new Date(dataCutoff).getTime() : null;

    /** Scan the folders; `known` is every file tracked so far, by path. */
    const scanFiles = async (known: Record<string, LocalFileState>): Promise<ScanResult> =>
      process.platform === "win32"
        ? applyWindowsEntryFlags(scanRoots(known), roots)
        : scanRoots(known);

    /** What a resync limited to one kind still has to read, after the page that returned `cursor`. */
    let pass: (PassWork & { cursor: string }) | undefined;

    /**
     * The files of one kind on the disk as the last sync recorded them, after `at` and, with
     * `folders`, in those alone. One the sync has not recorded, or that changed
     * since, is left to the next sync.
     */
    async function passWork(
      content: ResyncContent,
      { at, folders }: PassCursor,
    ): Promise<PassWork> {
      const known = await identities.read();
      const scan = await scanFiles(known);
      // A folder reached through a link has another name once the link resolves
      // again. One that is no longer known by its name is looked for in them all.
      const scope = folders?.every((folder) => roots.includes(folder)) ? folders : roots;
      const inScope = (path: string): boolean => {
        const root = rootOf(path);
        return root !== null && scope.includes(root);
      };
      const files = scan.files
        .flatMap((file): PassFile[] => {
          const state = known[file.absolutePath];
          if (!state || !isFileOfContent(file.mimeType, content)) return [];
          if (changedOnDisk(state, file) || !inScope(file.absolutePath)) return [];
          if (cutoffMs !== null && file.mtime < cutoffMs) return [];
          return [{ file, stableId: state.stableId, mtime: file.mtime, path: file.absolutePath }];
        })
        .filter((file) => at === undefined || comparePass(at, file) < 0)
        .sort(comparePass);
      const seen = new Set(scan.files.map((file) => file.absolutePath));
      const unreadFolders = new Set<string>();
      for (const [path, { mtime }] of Object.entries(known)) {
        if (seen.has(path)) continue;
        const verdict = classifyFile(basename(path));
        if (verdict.kind === "skip" || !isFileOfContent(verdict.mimeType, content)) continue;
        if (cutoffMs !== null && mtime < cutoffMs) continue;
        const root = rootOf(path);
        // Under no configured folder: it may be in any that cannot be read.
        for (const folder of root === null ? scan.gaps.keys() : [root]) {
          if (scan.gaps.has(folder) && scope.includes(folder)) unreadFolders.add(folder);
        }
      }
      return { files, unreadFolders: [...unreadFolders] };
    }

    /**
     * The documents of one PDF, none when it holds no text, or `"failed"`. A
     * picture is handed over for its copy and its text is not read, so it gives
     * a document only where there is none.
     */
    async function readForPass({ file, stableId }: PassFile): Promise<DocumentInput[] | "failed"> {
      if (!shouldExtractAttachment(file.mimeType, file.size, attachmentConfig).extract)
        return "failed";
      try {
        const bytes = readLocalFileBytes(file, { roots });
        if (file.via === "picture") {
          const { describe } = await readAttachmentWithPicture(
            { extractAttachment: extractAttachment!, pictures },
            {
              externalId: stableId,
              data: bytes,
              mimeType: file.mimeType,
              maxTextLength: attachmentConfig.maxTextLength,
              copyOnly: true,
            },
          );
          return describe ? documentsOf(file, { text: "" }, stableId, true).docs : [];
        }
        const result = await extractAttachment!(bytes, file.mimeType, {
          maxTextLength: attachmentConfig.maxTextLength,
        });
        if (result === null) return "failed";
        if (result.noText) return [];
        const { docs } = documentsOf(file, result, stableId);
        await savePreview(docs, bytes, file.mimeType);
        return docs;
      } catch (error) {
        if (isTransientSyncError(error)) throw error;
        log.warn(`Failed to read file ${file.displayPath}: ${toErrorMessage(error)}`);
        return "failed";
      }
    }

    /** Hand a file that became documents to the host for the preview of its first page. */
    async function savePreview(
      docs: readonly DocumentInput[],
      data: Uint8Array,
      mimeType: string,
    ): Promise<void> {
      const { externalId } = docs[0]!;
      await pictures?.consider({ externalId, data, mimeType, read: "text" });
    }

    /** What a file read through the extraction pipeline becomes, in the partition of its folder. */
    function documentsOf(
      file: LocalFileEntry,
      { text, extra, pages }: Pick<ExtractionResult, "text" | "extra" | "pages">,
      stableId: string,
      described = false,
    ): NormalizedFile {
      const allExtra = typeof pages === "number" ? { ...extra, pages } : extra;
      const normalized = normalizeFile(
        file,
        text,
        allExtra,
        providerId,
        sourceId,
        stableId,
        described,
      );
      const partitionKey = partitionOf(rootOf(file.absolutePath)!);
      for (const doc of normalized.docs) doc.partitionKey = partitionKey;
      return normalized;
    }

    const instance: SourceInstance<LocalFilesSyncCursor> = {
      probePermissionAccess: ({ signal }) =>
        probeRootReadAccess({ signal, roots: roots.map((path) => ({ path })) }),
      probeReadAccess: ({ signal }) =>
        probeTreeReadAccess({
          signal,
          roots: roots.map((path) => ({ path })),
          fileExtensions,
          exclude: (path) => isExcluded(path) || isRefusedPath(path.split(sep).join("/")),
        }),
      watchPaths: roots,
      watchDirectoryPaths: roots,
      watchFileExtensions: fileExtensions,

      /**
       * One page of a resync limited to PDFs or pictures. The files are found by
       * a scan of the folders and only those are opened. Every tracked file is named
       * by the snapshots whether or not it was read, so a file read here for the first
       * time needs no record; the source's cursor is left alone. A folder that
       * holds such files and cannot be read is owed until it can be: the page
       * that comes to it fails, so the pass does not end as if it had read them.
       */
      async syncContent(cursor, { content, signal }) {
        const page: ContentPassPage = {
          documents: [],
          cursor: {},
          hasMore: false,
          seen: 0,
          failed: 0,
        };
        if (!canReadContent(content, { attachmentConfig, extractAttachment, pictures }))
          return page;
        if (content === "pictures" && !readsPictures) return page;
        const position = passCursor(cursor);
        const { files, unreadFolders } =
          pass?.cursor === JSON.stringify(cursor) ? pass : await passWork(content, position);
        pass = undefined;
        if (position.folders && !position.at && unreadFolders.length > 0) {
          throw new SyncError(
            "transient",
            `Cannot read the ${content === "pdfs" ? "PDFs" : "pictures"} under ${unreadFolders.map((folder) => displayPath(folder)).join(", ")}`,
          );
        }
        const owed = position.folders ? { folders: position.folders } : {};
        let chars = 0;
        while (files.length > 0) {
          if (page.seen >= PASS_FILES_PER_PAGE || chars >= PAGE_TEXT_BUDGET_CHARS) break;
          signal.throwIfAborted();
          const next = files.shift()!;
          const read = await readForPass(next);
          page.seen++;
          if (read === "failed") page.failed = (page.failed ?? 0) + 1;
          else {
            page.documents.push(...read);
            for (const { content: text } of read) chars += text.length;
          }
          page.cursor = { mtime: next.mtime, path: next.path, ...owed };
        }
        if (files.length > 0) {
          pass = { cursor: JSON.stringify(page.cursor), files, unreadFolders };
          return { ...page, hasMore: true };
        }
        return unreadFolders.length > 0
          ? { ...page, cursor: { folders: unreadFolders }, hasMore: true }
          : { ...page, cursor: {} };
      },

      async sync(cursor) {
        pass = undefined;
        const isV1Cursor = cursor?.version === CURSOR_VERSION;
        const { fileMap: stored, generation } = await identities.begin();
        // Journal-only entries may come from an upload that never committed.
        // Keep their identity, but force them back through the read/upload path.
        const previousFileMap: Record<string, LocalFileState> = Object.fromEntries(
          Object.entries(stored).map(([path, state]) => [path, toReadAgain(state)]),
        );
        if (isV1Cursor && cursor) Object.assign(previousFileMap, cursor.fileMap);
        const isBootstrap = !cursor;

        const scan = await scanFiles(previousFileMap);
        let permissionDenied = scan.permissionDenied === true;
        // The cutoff decides what is worth reading. It does not decide what is
        // on the disk, so it is applied to the queue and not to the scan: a
        // file whose mtime moved below the window — restored from a backup,
        // unzipped over, touched — is still present, and dropping it from the
        // enumeration would ask for the deletion of a document that is fine.
        const allFiles = [...scan.files].sort((a, b) => a.mtime - b.mtime);
        const nowMs = Date.now();
        // A file that is back after being missing keeps its identity, and is
        // read again even when unchanged: its document may have been deleted
        // while it was away.
        for (const path of [...allFiles.map((file) => file.absolutePath), ...scan.placeholders]) {
          const prev = previousFileMap[path];
          if (prev?.missing) previousFileMap[path] = { ...toReadAgain(prev), missing: undefined };
        }
        // A file that would not open is tried once a cycle: later pages of the
        // same cycle pass over the ones it already tried.
        const cycleStartedAt =
          cursor?.cycleQueueTotal === undefined ? undefined : (cursor.cycleStartedAt ?? 0);
        const filesToProcess: LocalFileEntry[] = [];
        for (const file of allFiles) {
          const prev = previousFileMap[file.absolutePath];
          // While pictures are off, a tracked one keeps the document it has and
          // is read again, if it changed, once they are on.
          if (file.via === "picture" && !readsPictures && prev) continue;
          const needsPartition =
            prev !== undefined &&
            !prev.skipped &&
            prev.partitionKey !== partitionOf(rootOf(file.absolutePath)!);
          const needsExactIdentity =
            prev !== undefined &&
            file.fileIdentity !== undefined &&
            prev.fileIdentity !== file.fileIdentity;
          if (cutoffMs !== null && file.mtime < cutoffMs && !needsPartition && !needsExactIdentity)
            continue;
          if (!prev || changedOnDisk(prev, file) || needsPartition || needsExactIdentity) {
            filesToProcess.push(file);
          } else if (prev.skipped === UNOPENED) {
            if (cycleStartedAt === undefined || (prev.skippedAt ?? 0) < cycleStartedAt)
              filesToProcess.push(file);
          } else if (
            prev.skipped &&
            prev.skipped !== LEFT_OUT &&
            nowMs - (prev.skippedAt ?? 0) > SKIP_RETRY_MS
          ) {
            // A terminal skip ages out: the operator may have raised a cap
            // or installed an extraction backend since.
            filesToProcess.push(file);
          }
        }

        // Present-but-unread (iCloud placeholders, oversized or
        // currently-unextractable files): carried forward, never emitted,
        // never deleted. Otherwise the snapshot machinery would eventually
        // delete every evicted document from the corpus.
        const newFileMap: Record<string, LocalFileState> = { ...previousFileMap };
        const placeholderSet = new Set(scan.placeholders);
        // A refused alias does not make unrelated paths uncertain. Preserve
        // only known records under the exact file or directory it replaced.
        const hasUnsafeAncestor = createUnsafePathMatcher(scan.unsafePaths);
        // Untracked placeholders stay unknown until the bytes are local.

        // A folder the scan could not read in full holds no information about
        // what is missing from it, and that is true before the identity ladder
        // runs as well as after: a file under a dark folder is not gone, so
        // letting a file elsewhere inherit its identity would rewrite a
        // document that is about to come back unchanged.
        const gappedRoots = new Set(scan.gaps.keys());

        const disappearedByHash = new Map<string, LocalFileState[]>();
        const disappearedByInode = new Map<string, LocalFileState>();
        const disappearedPaths: string[] = [];
        const currentFiles = new Map(allFiles.map((file) => [file.absolutePath, file]));
        const currentSet = new Set(currentFiles.keys());
        const currentInodes = new Set(allFiles.map(fileIdentityKey));
        /**
         * The file this path held before, when it has been replaced in place:
         * its inode is no longer anywhere in the scan. An inode still present
         * elsewhere is that file moved away, and the identity goes with it.
         */
        const replacedAt = (file: LocalFileEntry): LocalFileState | undefined => {
          const prev = previousFileMap[file.absolutePath];
          if (!prev || prev.inode <= 0) return undefined;
          if (fileIdentityKey(prev) === fileIdentityKey(file)) return undefined;
          return currentInodes.has(fileIdentityKey(prev)) ? undefined : prev;
        };
        for (const [path, stateOf] of Object.entries(previousFileMap)) {
          if (currentSet.has(path)) {
            // An occupied old path can still be a move: its original inode
            // lives elsewhere and a new file now occupies the old name.
            const atPath = currentFiles.get(path)!;
            if (
              fileIdentityKey(atPath) !== fileIdentityKey(stateOf) &&
              currentInodes.has(fileIdentityKey(stateOf))
            ) {
              disappearedByInode.set(fileIdentityKey(stateOf), stateOf);
            }
            continue;
          }
          if (placeholderSet.has(path)) continue;
          const root = rootOf(path);
          if (root !== null && hasUnsafeAncestor(path)) {
            const rel = relative(root, path).split(sep).join("/");
            // Explicit exclusions still mean removal; uncertainty about an
            // alias must not overrule the operator's configured boundary.
            if (!isExcluded(rel) && !isRefusedPath(rel)) {
              if (stateOf.missing)
                newFileMap[path] = { ...toReadAgain(stateOf), missing: undefined };
              continue;
            }
          }
          if (root !== null && gappedRoots.has(root)) continue;
          disappearedPaths.push(path);
          // Skipped files carry no raw hash; matching an empty hash against
          // an unrelated skipped file of the same size would steal identity.
          if (stateOf.rawHash !== "") {
            const list = disappearedByHash.get(stateOf.rawHash);
            if (list) list.push(stateOf);
            else disappearedByHash.set(stateOf.rawHash, [stateOf]);
          }
          // Only a file that was here at the last scan is matched by inode:
          // a filesystem soon gives a deleted file's number to another file.
          if (stateOf.inode > 0 && !stateOf.missing)
            disappearedByInode.set(fileIdentityKey(stateOf), stateOf);
        }
        const disappearedRoots = new Set(disappearedPaths.map(rootOf));
        // Disappeared paths leave the cursor only where their deletions are
        // asserted below. Anything else forgets files an incomplete scan
        // refused to delete and leaks their documents forever.

        // Slice from zero: resolved files (indexed or recorded skipped)
        // leave the recomputed queue, so each page advances. Terminal skips
        // are recorded precisely so a page of them cannot repeat forever.
        // A page also ends once it has read its budget of text, so a run of
        // very long files is spread over pages instead of held in memory at
        // once. The file that crosses the budget is still finished.
        const batch: LocalFileEntry[] = [];
        let pageTextChars = 0;
        const documents: DocumentInput[] = [];
        /** Folders holding a file this cycle could not read. */
        const failedRoots = new Set<string>();

        // Terminal outcome: record the skip with the current mtime so the
        // file leaves the queue instead of pinning it forever. Retried when
        // the file changes or the skip ages out.
        // `stableId` is given for a file whose bytes already settled which one it is.
        const recordSkip = (file: LocalFileEntry, reason: string, stableId?: string): void => {
          const prev = previousFileMap[file.absolutePath];
          const inherited = prev ?? disappearedByInode.get(fileIdentityKey(file));
          if (!inherited && stableId === undefined) {
            const root = rootOf(file.absolutePath);
            if (root !== null && disappearedRoots.has(root)) {
              // Without bytes, this may be a moved file whose device identity
              // changed. Its prior document cannot be proved absent yet.
              failedRoots.add(root);
            }
          }
          newFileMap[file.absolutePath] = {
            mtime: file.mtime,
            contentHash: "",
            rawHash: "",
            size: file.size,
            inode: file.inode,
            device: file.device,
            ...(file.fileIdentity === undefined ? {} : { fileIdentity: file.fileIdentity }),
            stableId: stableId ?? inherited?.stableId ?? `file:${randomUUID()}`,
            // What was indexed before the skip is still stored, further
            // documents included, until the file itself goes.
            ...(inherited && partsOf(inherited) > 1 ? { parts: partsOf(inherited) } : {}),
            skipped: reason,
            skippedAt: nowMs,
          };
        };
        // A text file is read whole up to the same size a file read through
        // the pipeline may weigh.
        const textByteCeiling = Math.max(
          MIN_DIRECT_TEXT_CEILING_BYTES,
          attachmentConfig.maxSizeBytes,
        );

        /** The id of the file at this path, by what it holds and what is known of it. */
        const identify = (file: LocalFileEntry, rawHash: string): string => {
          const previousAtPath = previousFileMap[file.absolutePath];
          const sameFile =
            previousAtPath !== undefined &&
            fileIdentityKey(previousAtPath) === fileIdentityKey(file);
          const upgradingLegacyIdentity =
            file.fileIdentity !== undefined &&
            previousAtPath !== undefined &&
            previousAtPath.fileIdentity === undefined;
          return sameFile || upgradingLegacyIdentity
            ? previousAtPath!.stableId
            : resolveStableId(
                rawHash,
                file,
                disappearedByHash,
                disappearedByInode,
                replacedAt(file),
              );
        };

        for (const file of filesToProcess) {
          if (batch.length >= PAGE_SIZE || pageTextChars >= PAGE_TEXT_BUDGET_CHARS) break;
          batch.push(file);
          let text: string;
          let opened = false;
          let extracted: Pick<ExtractionResult, "extra" | "pages"> = {};
          let extractedFrom: Uint8Array | undefined;
          let picture: { stableId: string; rawHash: string; described: boolean } | undefined;
          try {
            if (file.via === "text") {
              if (file.size > textByteCeiling) {
                log.debug(`Skipping oversized text file ${file.displayPath} (${file.size} bytes)`);
                recordSkip(file, "too-large");
                continue;
              }
              text = new TextDecoder("utf-8", { fatal: false }).decode(
                readLocalFileBytes(file, { roots }),
              );
              opened = true;
            } else {
              if (!extractAttachment || !attachmentConfig.enabled) {
                // No extractor wired: recorded, retried when one is (or the
                // skip ages out) rather than re-attempted every page.
                recordSkip(file, "unextractable");
                continue;
              }
              const check = shouldExtractAttachment(file.mimeType, file.size, attachmentConfig);
              if (!check.extract) {
                if (check.reason === "too-large") {
                  log.debug(`Skipping oversized file ${file.displayPath} (${file.size} bytes)`);
                }
                recordSkip(file, check.reason ?? "excluded");
                continue;
              }
              const bytes = readLocalFileBytes(file, { roots });
              opened = true;
              if (bytes.length === 0) {
                recordSkip(file, "empty");
                continue;
              }
              if (file.via === "picture") {
                // Its copy is offered under its id, so that is settled first.
                const rawHash = createHash("sha256").update(bytes).digest("hex");
                picture = { stableId: identify(file, rawHash), rawHash, described: false };
                const read = await readAttachmentWithPicture(
                  { extractAttachment, pictures },
                  {
                    externalId: picture.stableId,
                    data: bytes,
                    mimeType: file.mimeType,
                    maxTextLength: attachmentConfig.maxTextLength,
                  },
                );
                picture.described = read.describe;
                if (!read.describe && (read.result === null || read.result.noText)) {
                  // One that only moved while pictures are off was not judged.
                  const judged = read.result !== null && readsPictures;
                  recordSkip(file, judged ? LEFT_OUT : "unextractable", picture.stableId);
                  continue;
                }
                text = read.describe ? "" : read.result!.text;
                if (!read.describe) extracted = read.result!;
              } else {
                // A transient extraction-backend failure throws out of here;
                // it is recorded below as unreadable and retried when the file
                // changes or the skip ages out. Null / no-text is terminal.
                const result = await extractAttachment(bytes, file.mimeType, {
                  maxTextLength: attachmentConfig.maxTextLength,
                });
                if (result === null || result.noText) {
                  recordSkip(file, result === null ? "unextractable" : "no-text");
                  continue;
                }
                text = result.text;
                extracted = result;
                extractedFrom = bytes;
              }
            }
          } catch (err) {
            if (isCollectionBlocked(err)) permissionDenied = true;
            const reason = opened ? "unreadable" : UNOPENED;
            const root = rootOf(file.absolutePath);
            const previous = previousFileMap[file.absolutePath];
            if (root !== null && !previous) failedRoots.add(root);
            log.warn(
              `Failed to read file ${file.displayPath}: ${err instanceof Error ? err.message : String(err)}`,
            );
            if (previous) {
              newFileMap[file.absolutePath] = {
                ...previous,
                mtime: file.mtime,
                skipped: reason,
                skippedAt: nowMs,
              };
            } else recordSkip(file, reason, picture?.stableId);
            continue;
          }
          pageTextChars += text.length;
          const rawHash = picture?.rawHash ?? computeContentHash(text);
          const stableId = picture?.stableId ?? identify(file, rawHash);
          // The stableId moved here: any other path still carrying it is the
          // rename source, not a second file (true duplicates never share —
          // the ladder only matches just-vanished paths). Collapse so the
          // cursor can't accumulate stale entries across incomplete scans.
          for (const [otherPath, otherState] of Object.entries(newFileMap)) {
            if (otherPath !== file.absolutePath && otherState.stableId === stableId) {
              delete newFileMap[otherPath];
            }
          }
          const { docs, contentHash } = documentsOf(
            file,
            { text, extra: extracted.extra, pages: extracted.pages },
            stableId,
            picture?.described,
          );
          if (extractedFrom) await savePreview(docs, extractedFrom, file.mimeType);
          const { partitionKey } = docs[0]!;
          const prevAtPath = previousFileMap[file.absolutePath];
          const unchanged =
            prevAtPath !== undefined &&
            prevAtPath.contentHash === contentHash &&
            prevAtPath.partitionKey === partitionKey &&
            prevAtPath.stableId === stableId &&
            partsOf(prevAtPath) === docs.length;
          if (!unchanged) documents.push(...docs);
          newFileMap[file.absolutePath] = {
            mtime: file.mtime,
            contentHash,
            rawHash,
            size: file.size,
            inode: file.inode,
            device: file.device,
            ...(file.fileIdentity === undefined ? {} : { fileIdentity: file.fileIdentity }),
            stableId,
            partitionKey,
            ...(docs.length > 1 ? { parts: docs.length } : {}),
          };
        }
        const queueLeft = batch.length < filesToProcess.length;

        // What each folder holds, folder by folder. A folder whose walk
        // stopped short vouches for nothing; the ones that read cleanly still
        // do, so a file deleted in an unaffected folder is noticed this cycle
        // rather than waiting on whatever went wrong elsewhere.
        const enumeration = new SnapshotEnumeration(roots.map(partitionOf));
        for (const [root, reason] of scan.gaps) enumeration.gap(partitionOf(root), reason);
        // A file this cycle could not read is a hole in the folder holding it:
        // its identity is unknown, so naming the rest of that folder would ask
        // for its document to be swept.
        for (const root of failedRoots) {
          if (gappedRoots.has(root)) continue;
          enumeration.gap(
            partitionOf(root),
            "A file under this folder could not be read this cycle",
          );
          gappedRoots.add(root);
        }
        // A tracked file that is gone from a folder that read cleanly is
        // remembered as missing, and reported deleted once a later scan still
        // does not find it. One in a folder that did not read is left exactly
        // as it was. A file whose disk may be away is never reported: the
        // snapshot leaves it out, and the gateway waits before believing that.
        const deletedExternalIds: string[] = [];
        const pending: string[] = [];
        const held: string[] = [];
        let deletionsLeft = false;
        if (!queueLeft) {
          const sameDisk = createDiskCheck();
          const emptyRoots = new Set(roots.filter(isEmptyDirectory));
          const liveIds = new Set(
            Object.values(newFileMap).flatMap((state) => (state.missing ? [] : [state.stableId])),
          );
          for (const path of disappearedPaths) {
            const state = newFileMap[path];
            // Claimed by the path the file moved to.
            if (state === undefined) continue;
            const root = rootOf(path);
            if (root === null ? scan.gaps.size > 0 : gappedRoots.has(root)) continue;
            // A folder taken out of the settings says nothing about a disk.
            const diskAway =
              root !== null && (emptyRoots.has(root) || !sameDisk(path, root, state.device));
            const missing =
              state.missing?.diskAway === diskAway ? state.missing : { since: nowMs, diskAway };
            const age = nowMs - missing.since;
            if (diskAway || age < DELETION_CONFIRM_MS) {
              newFileMap[path] = { ...state, missing };
              // A file never indexed has nothing in search to speak of.
              if (state.rawHash === "") continue;
              if (!diskAway) pending.push(path);
              else if (age < HELD_NOTICE_MS) held.push(path);
              continue;
            }
            if (deletedExternalIds.length >= DELETIONS_PER_PAGE) {
              deletionsLeft = true;
              break;
            }
            delete newFileMap[path];
            if (!liveIds.has(state.stableId)) deletedExternalIds.push(state.stableId);
          }
        }
        const hasMore = queueLeft || deletionsLeft;
        // A folder is only vouched for once the last page of the cycle has
        // run: until then the queue still holds files whose identity has not
        // been computed, and a claim naming the rest is an instruction to
        // delete them.
        if (!hasMore) {
          let unattributed = 0;
          for (const [path, stateOf] of Object.entries(newFileMap)) {
            const root = rootOf(path);
            if (stateOf.missing && (root !== null || scan.gaps.size === 0)) continue;
            if (root === null) {
              // An unavailable configured symlink may have lost its canonical
              // spelling. Until its root can be read, this is not evidence of
              // an intentional scope removal.
              unattributed += 1;
              continue;
            }
            if (gappedRoots.has(root)) continue;
            enumeration.add(
              partitionOf(root),
              continuationExternalIds(stateOf.stableId, partsOf(stateOf)),
            );
          }
          if (unattributed > 0) {
            enumeration.blindSpot(`${unattributed} tracked file(s) are under no configured folder`);
          }
          for (const root of roots) {
            if (!gappedRoots.has(root)) enumeration.cover(partitionOf(root));
          }
        }
        const withheld = enumeration.withheldReason();
        if (!hasMore && withheld) log.warn(`Local Files: ${withheld}`);

        // The collector refuses a claiming page carrying a document from a
        // folder that page does not vouch for, and it is right to: the two
        // statements contradict each other. Rather than lose the page, the
        // cycle keeps the documents and says nothing about what is present.
        const claims = enumeration.claims();
        const strayDocument = documents.some((doc) => {
          const partition = doc.partitionKey;
          return (
            partition === undefined ||
            [...gappedRoots].some((root) => partitionOf(root) === partition)
          );
        });
        // The enumeration's own verdict, not a count of claims: a hole in the
        // list of folders is not a gapped folder, and only it knows that.
        const snapshot = !hasMore && !strayDocument ? enumeration.result() : undefined;

        const cycleTotal = cursor?.cycleQueueTotal ?? filesToProcess.length;
        // The cycle's running position: every queued file a page has worked
        // through, including one skipped or left unchanged, which emits no
        // document.
        const processed = Math.min(cycleTotal, (cursor?.cycleProcessed ?? 0) + batch.length);
        const updatedCursor: LocalFilesSyncCursor = {
          version: CURSOR_VERSION,
          fileMap: newFileMap,
          cycleQueueTotal: hasMore ? cycleTotal : undefined,
          cycleProcessed: hasMore ? processed : undefined,
          cycleStartedAt: hasMore ? (cycleStartedAt ?? nowMs) : undefined,
        };
        const progress: SyncProgress | undefined =
          cycleTotal > 0
            ? {
                phase: isBootstrap ? "bootstrap" : "incremental",
                total: cycleTotal,
                processed,
              }
            : undefined;

        if (!hasMore && snapshot === undefined && (strayDocument || claims.length === 0)) {
          // Not covered by the enumeration's own reason: it can be complete
          // while this page still says nothing, because a document from a
          // folder it does not vouch for would contradict the claims.
          log.warn(
            "Local Files: nothing vouched for this cycle, so no deletion is detected. " +
              (strayDocument
                ? "A document on this page came from a folder that did not read in full."
                : "No folder read in full."),
          );
        }
        log.info(
          `Sync page: ${documents.length} docs, -${deletedExternalIds.length}, ${processed}/${cycleTotal} queue ` +
            `(tree: ${allFiles.length}, hasMore: ${hasMore}, folders vouched for: ` +
            `${strayDocument ? 0 : claims.length}/${roots.length})`,
        );
        const tracked = Object.fromEntries(
          Object.entries(newFileMap).filter(([, state]) => !state.missing),
        );
        // A tracked file the scan did not reach (its folder was unreadable
        // this time, or it is evicted to the cloud) still has a document, so
        // its directory stays listed.
        knownDirectories = [
          ...new Set([...scan.directories, ...Object.keys(tracked).map((path) => dirname(path))]),
        ];
        // Persist before offering the page: even a lost upload must retry the same identities.
        await identities.write(newFileMap, generation);
        const withheldIssue = hasMore ? undefined : enumeration.withheldIssue();
        // A folder that is gone explains the whole gap, and says more than that
        // deletions are waiting.
        const issue =
          withheldIssue && gappedRoots.size === scan.missingRoots.length
            ? { ...withheldIssue, ...missingRootsReport(scan.missingRoots) }
            : withheldIssue;
        const unopened = unopenedIssue(tracked);
        const pictureLimit = pictureLimitIssue(scan.picturesOverLimit);
        const oversized = oversizedIssue(tracked, attachmentConfig.maxSizeBytes);
        return syncPage(documents, updatedCursor, {
          hasMore,
          deletedExternalIds,
          issues: hasMore
            ? undefined
            : [
                ...(issue ? [issue] : []),
                ...(unopened ? [unopened] : []),
                ...(oversized ? [oversized] : []),
                ...(pictureLimit ? [pictureLimit] : []),
                ...(held.length > 0 ? [heldIssue(held)] : []),
                ...(pending.length > 0 ? [pendingIssue(pending)] : []),
              ],
          ...(permissionDenied ? { permissionDenied: true as const } : {}),
          // The whole-source form when the read was complete; folder by folder
          // when it was not but some folders still read cleanly; and nothing
          // at all otherwise, which an empty claim list would state as if it
          // were a finding.
          ...(snapshot !== undefined
            ? { presentExternalIds: snapshot, membershipCoverage: "all-history" }
            : !hasMore && !strayDocument && claims.length > 0
              ? {
                  presentClaims: claims.map((claim) => ({
                    ...claim,
                    membershipCoverage: "all-history" as const,
                  })),
                }
              : {}),
          progress,
        });
      },
    };
    return withFilterLists(instance, {
      // Listed from what the sync's own scan found, so listing reads nothing
      // from the disk and costs one step per directory.
      [LOCAL_FILES_FOLDER_FIELD]: () => {
        if (knownDirectories === undefined) {
          throw new FilterListNotReadyError("the folders have not been read yet");
        }
        return directoryFilterList(knownDirectories, { roots, home: homedir() });
      },
    });
  },
});
