// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Index policy for the Local Files source: what gets indexed and what must
 * never be. Both axes are allow-lists — a small set of file types plus
 * operator-chosen roots — with a deny-list as the second line of defence
 * inside them. A deny-list over a home directory is a losing game; the
 * allow-list is what keeps a hostile tree out of the corpus.
 */

import { posix, win32 } from "node:path";

const SENSITIVE_DIRECTORY_NAMES = new Set([".config", "library", ".ssh", ".aws", ".gnupg", ".git"]);
const WINDOWS_SENSITIVE_DIRECTORY_NAMES = new Set([
  "appdata",
  "application data",
  "local settings",
  "programdata",
  "windows",
  "program files",
  "program files (x86)",
  "system volume information",
  "$recycle.bin",
  "windowsapps",
  "wpsystem",
  "config.msi",
]);

/** Protect absolute config/system locations even when selected as a root or reached by an alias. */
export function isProtectedAbsolutePath(
  path: string,
  options: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {},
): boolean {
  const platform = options.platform ?? process.platform;
  const api = platform === "win32" ? win32 : posix;
  const parts = path.split(platform === "win32" ? /[\\/]/u : "/");
  if (parts.some((part) => SENSITIVE_DIRECTORY_NAMES.has(part.toLowerCase()))) return true;
  if (platform !== "win32") return false;
  if (parts.some((part) => WINDOWS_SENSITIVE_DIRECTORY_NAMES.has(part.toLowerCase()))) return true;
  const env = options.env ?? process.env;
  for (const variable of ["LOCALAPPDATA", "APPDATA", "PROGRAMDATA", "WINDIR", "SystemRoot"]) {
    const directory = env[variable];
    if (!directory || !api.isAbsolute(directory)) continue;
    const rel = api.relative(directory, path);
    if (rel !== ".." && !rel.startsWith(`..${api.sep}`) && !api.isAbsolute(rel)) return true;
  }
  return false;
}

/** Extension (lowercase, no dot) → canonical MIME type the pipeline can extract. */
export const ALLOWED_EXTENSIONS: Record<string, string> = {
  // Plain text: read directly, never sent through the extraction pipeline.
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  // Everything else routes through the shared attachment-extraction pipeline
  // (`CreateOptions.extractAttachment`) — the first local source to do so.
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  doc: "application/msword",
  xls: "application/vnd.ms-excel",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  rtf: "application/rtf",
  html: "text/html",
  eml: "message/rfc822",
  ics: "text/calendar",
  pkpass: "application/vnd.apple.pkpass",
};

/** Extensions read as UTF-8 directly instead of via the extraction pipeline. */
export const DIRECT_TEXT_EXTENSIONS = new Set(["txt", "md", "markdown", "csv", "json"]);

/**
 * Pictures, by extension. They are read only once the owner has this source
 * keep small image copies: a disk holds far more of them than documents.
 */
export const PICTURE_EXTENSIONS: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  tiff: "image/tiff",
  tif: "image/tiff",
  bmp: "image/bmp",
  heic: "image/heic",
  heif: "image/heif",
};

/**
 * Folders a photo or video program keeps as one library. Their pictures are
 * its own copies and thumbnails, under names that say nothing.
 */
const MEDIA_LIBRARY_SUFFIXES = [
  ".photoslibrary",
  ".migratedphotolibrary",
  ".photolibrary",
  ".aplibrary",
  ".lrlibrary",
  ".lrdata",
  ".imovielibrary",
  ".fcpbundle",
];

/** True when a root-relative path is inside the library of a photo or video program. */
export function isInMediaLibrary(relativePath: string): boolean {
  return relativePath
    .toLowerCase()
    .split("/")
    .slice(0, -1)
    .some((segment) => MEDIA_LIBRARY_SUFFIXES.some((suffix) => segment.endsWith(suffix)));
}

/** Archives and disk images: a recursion hazard, never indexed. */
const ARCHIVE_EXTENSIONS = new Set([
  "zip",
  "dmg",
  "pkg",
  "iso",
  "vmdk",
  "tar",
  "gz",
  "rar",
  "7z",
  "exe",
  "app",
]);

/** Media: transcription cost unbounded, revisit later. */
const MEDIA_EXTENSIONS = new Set(["mp4", "mov", "mp3", "wav", "m4a", "flac", "ogg", "avi", "mkv"]);

/** Directory names refused anywhere in the tree, case-insensitive. */
const REFUSED_DIR_NAMES = new Set([
  ...SENSITIVE_DIRECTORY_NAMES,
  "node_modules",
  ".git",
  ".svn",
  ".hg",
  "__pycache__",
  ".venv",
  "venv",
  ".tox",
  "build",
  "dist",
  "target",
  "pods",
  // Never index under a platform config dir even if a root points at one —
  // this is where Omnesis's own keyring and token files live.
  ".config",
  "library",
  ".ssh",
  ".aws",
  ".gnupg",
]);

/**
 * Basenames refused before a file is ever read — indexing one puts a secret
 * into a search index, an embedding, and potentially a model prompt. Err on
 * the side of annoyance. Case-insensitive.
 */
const SECRET_BASENAMES = new Set([
  ".env",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "credentials",
  "keychain",
]);

const SECRET_PREFIXES = [".env.", "id_rsa.", "id_ed25519.", "id_ecdsa."];
const SECRET_SUFFIXES = [".pem", ".key", ".p12", ".pfx", ".kdbx", ".keychain", ".wallet"];

const SECRET_DIR_NAMES = new Set([".ssh", ".aws", ".gnupg"]);

/**
 * Obsidian vaults belong to their dedicated source. Git working trees use
 * the ordinary file policy; only their metadata directory is refused.
 */
export function subtreePruneReason(entryNames: readonly string[]): string | null {
  return entryNames.includes(".obsidian") ? "obsidian-vault" : null;
}

/** Hard ceilings for a hostile tree (cf. the agent-session harness). */
export const MAX_INDEXED_FILES = 25_000;
/**
 * Pictures have a ceiling of their own, so a photo collection takes no room
 * from the documents beside it. Reaching it leaves the scan complete.
 */
export const MAX_INDEXED_PICTURES = 10_000;
export const MAX_SCAN_ENTRIES = 250_000;
export const MAX_SCAN_DEPTH = 32;
/**
 * The most text one document of a file carries, in characters; a longer text
 * continues in further documents.
 */
export const FILE_PART_CHARS = 1_000_000;
/**
 * The least a text file may weigh before it is left out as too large,
 * whatever the attachment size limit is set to. The limit itself is that
 * setting, the same one that bounds a file read through the pipeline.
 */
export const MIN_DIRECT_TEXT_CEILING_BYTES = 1_000_000;
/**
 * The most text, in characters, one page of a sync reads before it ends and
 * leaves the rest of the queue to the next page.
 */
export const PAGE_TEXT_BUDGET_CHARS = 16_000_000;
/** Files at or below this size carry no signal. */
export const MIN_FILE_BYTES = 1;

/** Outcome of classifying one directory entry. */
export type EntryVerdict =
  | { kind: "index"; mimeType: string; via: "text" | "extract" | "picture" }
  | { kind: "skip"; reason: string };

function extensionOf(basename: string): string {
  const dot = basename.lastIndexOf(".");
  return dot > 0 ? basename.slice(dot + 1).toLowerCase() : "";
}

function isSecretFile(basename: string): boolean {
  const lower = basename.toLowerCase();
  if (SECRET_BASENAMES.has(lower)) return true;
  if (SECRET_PREFIXES.some((p) => lower.startsWith(p))) return true;
  if (SECRET_SUFFIXES.some((s) => lower.endsWith(s))) return true;
  return false;
}

/** True when a name is what macOS leaves behind for an evicted iCloud file. */
export function isIcloudPlaceholder(basename: string): boolean {
  return basename.startsWith(".") && basename.toLowerCase().endsWith(".icloud");
}

/**
 * The name the file has when its bytes are local again.
 *
 * macOS hides an evicted file and re-suffixes it, so the placeholder and the
 * file are two names for one thing. Everything this source stores is keyed on
 * the second one, which is what makes the mapping load-bearing rather than
 * cosmetic: without it an eviction reads as a deletion.
 */
export function icloudPlaceholderTarget(basename: string): string {
  return basename.slice(1, -".icloud".length);
}

/** True when any path segment of a root-relative path is refused. */
export function isRefusedPath(
  relativePath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const segments = relativePath.split("/");
  for (const segment of segments) {
    const lower = segment.toLowerCase();
    if (segment.startsWith(".")) return true;
    if (REFUSED_DIR_NAMES.has(lower)) return true;
    if (platform === "win32" && WINDOWS_SENSITIVE_DIRECTORY_NAMES.has(lower)) return true;
    if (SECRET_DIR_NAMES.has(lower)) return true;
    // macOS application bundles are directories that look like files.
    if (lower.endsWith(".app")) return true;
  }
  const base = segments[segments.length - 1]!;
  return isSecretFile(base);
}

export function classifyFile(basename: string): EntryVerdict {
  // Secrets first: a secret dotfile is a secret, not merely a dotfile.
  if (isSecretFile(basename)) return { kind: "skip", reason: "secret" };
  // iCloud-evicted placeholders before the dotfile rule, because macOS names
  // one by hiding it: `report.pdf` evicted becomes `.report.pdf.icloud`, so
  // every placeholder is also a dotfile and the ordering decides which of the
  // two things it is reported as. Reading one triggers a download; the caller
  // records it as present-but-unread and never opens it.
  if (isIcloudPlaceholder(basename)) return { kind: "skip", reason: "icloud-placeholder" };
  if (basename.startsWith(".")) return { kind: "skip", reason: "dotfile" };
  const ext = extensionOf(basename);
  if (!ext) return { kind: "skip", reason: "no-extension" };
  if (Object.hasOwn(PICTURE_EXTENSIONS, ext))
    return { kind: "index", mimeType: PICTURE_EXTENSIONS[ext]!, via: "picture" };
  if (ARCHIVE_EXTENSIONS.has(ext)) return { kind: "skip", reason: "archive" };
  if (MEDIA_EXTENSIONS.has(ext)) return { kind: "skip", reason: "media" };
  const mimeType = Object.hasOwn(ALLOWED_EXTENSIONS, ext) ? ALLOWED_EXTENSIONS[ext]! : undefined;
  if (!mimeType) return { kind: "skip", reason: "type-excluded" };
  return {
    kind: "index",
    mimeType,
    via: DIRECT_TEXT_EXTENSIONS.has(ext) ? "text" : "extract",
  };
}
