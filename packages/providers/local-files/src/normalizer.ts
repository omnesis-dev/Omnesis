// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { dirname } from "node:path";
import { computeContentHash, extractionContentState, fileKindName } from "@omnesis/core";
import { directoryFilterId } from "@omnesis/source-sdk";
import { renderTextParts } from "@omnesis/types";
import { FILE_PART_CHARS } from "./policy.js";
import type { DocumentInput, ProviderId, SourceId } from "@omnesis/types";
import type { LocalFileEntry } from "./types.js";
import type { ExtractionResult } from "@omnesis/core";

/** Folder segments become facet tags — at most this many, longest-prefix. */
const MAX_TAG_SEGMENTS = 8;
const MAX_TAG_LENGTH = 64;
/** Below this much non-space text the document is noise, not signal. */
const LOW_SIGNAL_TEXT_CHARS = 100;

function folderTags(dirSegments: string[]): string[] {
  return dirSegments
    .filter((s) => s.length > 0)
    .slice(0, MAX_TAG_SEGMENTS)
    .map((s) => (s.length > MAX_TAG_LENGTH ? s.slice(0, MAX_TAG_LENGTH) : s));
}

export interface NormalizedFile {
  /** The file's documents: one, or the parts of a text too long for one. */
  docs: DocumentInput[];
  /** What the file's documents say, as one hash: the document's own when there is one. */
  contentHash: string;
}

export function normalizeFile(
  entry: LocalFileEntry,
  extractedText: string,
  extractedExtra: ExtractionResult["extra"],
  providerId: ProviderId,
  sourceId: SourceId,
  /** The file's stable id: the first document's `externalId`, and the base of the others'. */
  stableId: string,
  /** The file is a picture no text was read from: its document is the heading alone. */
  described = false,
): NormalizedFile {
  const name = entry.displayPath.split("/").pop() ?? entry.displayPath;
  const partTitle = (part: number, parts: number): string =>
    part === 1 ? name : `${name} (part ${part} of ${parts})`;
  const headerOf = (part: number, parts: number): string =>
    [
      `# ${partTitle(part, parts)}`,
      "",
      `**Type:** ${fileKindName(entry.mimeType)}`,
      `**Location:** ${entry.displayPath}`,
      "",
      "---",
      "",
      "",
    ].join("\n");
  const rendered = renderTextParts({
    externalId: stableId,
    maxChars: FILE_PART_CHARS,
    body: extractedText,
    header: headerOf,
  });

  // Hash the raw extracted text — not the rendered wrapper — so the same
  // bytes match across sources that render differently. This is the
  // cross-source `duplicate-content` join key (Drive, mail attachments). It
  // is the hash of the whole text and sits on the first document only.
  const extractedContentHash = computeContentHash(extractedText);
  const folder = directoryFilterId(dirname(entry.absolutePath));
  // Copying a photo to this disk keeps the time it was last modified, which is
  // usually when it was taken, and not the time it was created.
  const createdMs = entry.via === "picture" ? Math.min(entry.ctime, entry.mtime) : entry.ctime;

  const docs = rendered.map(({ externalId, content, continuation, part, parts }): DocumentInput => {
    const nonSpace = content.slice(headerOf(part, parts).length).replace(/\s/g, "").length;
    return {
      providerId,
      sourceId,
      externalId,
      title: partTitle(part, parts),
      content,
      contentHash: computeContentHash(content),
      ...(part === 1 && !described ? { extractedContentHash } : {}),
      ...(continuation ? { continuation } : {}),
      metadata: {
        // No reliable destination exists: `file:` is blocked in both clients
        // and a device-qualified path is an internal identity URI. Omitted
        // per the sourceUrl contract; the path below is display, not action.
        tags: folderTags(entry.dirSegments),
        documentType: "file",
        // Your-own-data source: no platform identity, just authorship.
        people: [{ role: "author", isSelf: true }],
        ...(nonSpace < LOW_SIGNAL_TEXT_CHARS ? { lowSignal: true as const } : {}),
        ...(described
          ? { contentState: "description" as const }
          : extractionContentState({ extra: extractedExtra })),
        extra: {
          ...(extractedExtra ?? {}),
          path: entry.displayPath,
          directory: entry.dirSegments.join("/"),
          // Null only for a path too long to be an id; the file then carries
          // no folder, which a filter reads as "not known".
          ...(folder !== null ? { folder } : {}),
          mimeType: entry.mimeType,
          fileSize: entry.size,
        },
      },
      sourceCreatedAt: new Date(createdMs).toISOString(),
      sourceUpdatedAt: new Date(entry.mtime).toISOString(),
    };
  });
  const contentHash =
    docs.length === 1
      ? docs[0]!.contentHash
      : computeContentHash(docs.map((doc) => doc.contentHash).join("\n"));
  return { docs, contentHash };
}
